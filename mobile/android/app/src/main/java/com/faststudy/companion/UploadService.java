package com.faststudy.companion;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

// Runs the page's uploads as a foreground service, so closing the app does not stop them. A job is a
// list of pinned requests run in order; jobs live here for the process's life, so a reopened app lists
// them. Each has its own notification: progress and Cancel while it runs, then the outcome.
public class UploadService extends Service {

    static final String EXTRA_ID = "id";
    private static final String EXTRA_NOTIFICATION = "notification";
    private static final String ACTION_CANCEL = "com.faststudy.companion.CANCEL_UPLOAD";
    private static final String CHANNEL = "uploads";
    private static final int PROGRESS_STEP = 256 * 1024;
    // The desktop answers only once the whole body is stored, which for a large video takes a while.
    private static final int READ_TIMEOUT_MS = 120_000;
    // Android rate-limits notification updates; one a second is plenty for a progress bar.
    private static final long NOTIFY_EVERY_MS = 1_000;
    private static final long WAKE_MAX_MS = 6 * 60 * 60 * 1000L;
    private static final AtomicInteger NOTIFICATION_IDS = new AtomicInteger(1000);

    // Every job this process ran, oldest first; guarded by itself.
    private static final Map<String, Job> JOBS = new LinkedHashMap<>();
    // The plugin of the page now open, told of every change; null while no page is.
    static volatile Listener listener;

    interface Listener {
        void onJob(JSObject job);
    }

    // The words the notification shows, in the page's language.
    static final class Notice {
        String channel = "";
        String uploading = "";
        String done = "";
        String failed = "";
        String cancel = "";
    }

    static final class Step {
        String method;
        String url;
        JSONObject headers;
        // The body: a shared or picked file, opened while the app's screen still holds its read grant
        // (a shared file's ends with the app's task), else `body` as UTF-8, else none.
        InputStream file;
        String body;
        // `optional`: a failure is ignored; `always`: runs after an earlier failure or a cancel too.
        boolean optional;
        boolean always;
    }

    static final class Job {
        final String id;
        final String meta;
        final String pin;
        final List<Step> steps;
        final long total;
        final Notice notice;
        final int notificationId = NOTIFICATION_IDS.incrementAndGet();
        volatile String status = "uploading";
        volatile long sent;
        volatile boolean cancelled;
        // Android ended the service's time, so a cancel is not the user's.
        volatile boolean timedOut;
        // Every byte is sent: a cancel now is ignored, since the computer may already hold the files.
        volatile boolean committed;
        final Step lastFile;
        volatile HttpsURLConnection conn;
        // The failing answer, or the transport's code when none came.
        Integer answerStatus;
        String answerBody;
        String code;
        long notifiedAt;

        Job(String id, String meta, String pin, List<Step> steps, long total, Notice notice) {
            this.id = id;
            this.meta = meta;
            this.pin = pin;
            this.steps = steps;
            this.total = total;
            this.notice = notice;
            Step last = null;
            for (Step step : steps) if (step.file != null) last = step;
            lastFile = last;
        }

        // Closes the files no step sent.
        void close() {
            for (Step step : steps) {
                if (step.file == null) continue;
                try {
                    step.file.close();
                } catch (IOException e) {
                    // nothing left to read from it
                }
            }
        }

        synchronized JSObject toJs() {
            JSObject out = new JSObject();
            out.put("id", id);
            out.put("meta", meta);
            out.put("status", status);
            out.put("sent", sent);
            out.put("committed", committed);
            out.put("total", total < 0 ? JSONObject.NULL : total);
            if (answerStatus != null) {
                JSObject answer = new JSObject();
                answer.put("status", answerStatus);
                answer.put("body", answerBody == null ? "" : answerBody);
                out.put("answer", answer);
            }
            if (code != null) out.put("code", code);
            return out;
        }
    }

    private final ExecutorService io = Executors.newCachedThreadPool();
    private PowerManager.WakeLock wake;
    // The job whose notification keeps the service in the foreground; guarded by `this`.
    private Job foreground;
    // Android ended the service's time; jobs still finishing post only their outcome.
    private boolean timedOut;
    // The newest start, so a stop never lands on a start not yet handled.
    private volatile int lastStartId;

    // Registers the job and starts the service on it; rethrows when Android refuses the start.
    static void start(Context context, Job job) {
        synchronized (JOBS) {
            JOBS.put(job.id, job);
        }
        Intent intent = new Intent(context, UploadService.class).putExtra(EXTRA_ID, job.id);
        try {
            if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent);
            else context.startService(intent);
        } catch (RuntimeException e) {
            // e.g. Android 12+ refuses a start from the background: the job never runs, so it is not listed.
            synchronized (JOBS) {
                JOBS.remove(job.id);
            }
            job.close();
            throw e;
        }
        emit(job);
    }

    static List<JSObject> list() {
        List<JSObject> out = new ArrayList<>();
        synchronized (JOBS) {
            for (Job job : JOBS.values()) out.add(job.toJs());
        }
        return out;
    }

    static void cancel(String id) {
        cancel(id, false);
    }

    // `force`: Android's time limit, which a sent upload cannot outlast either.
    private static void cancel(String id, boolean force) {
        Job job;
        synchronized (JOBS) {
            job = JOBS.get(id);
        }
        if (job == null) return;
        synchronized (job) {
            if (job.cancelled || (job.committed && !force)) return;
            job.cancelled = true;
        }
        // Off the caller's thread: a TLS close may touch the network.
        HttpsURLConnection conn = job.conn;
        if (conn != null) new Thread(conn::disconnect).start();
    }

    // A page being torn down may throw; the upload must not hear of it.
    private static void emit(Job job) {
        Listener current = listener;
        if (current == null) return;
        try {
            current.onJob(job.toJs());
        } catch (RuntimeException e) {
            // the next page lists the job instead
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        lastStartId = startId;
        String id = intent == null ? null : intent.getStringExtra(EXTRA_ID);
        if (intent != null && ACTION_CANCEL.equals(intent.getAction())) {
            if (id != null) cancel(id);
            dropOrphan(intent.getIntExtra(EXTRA_NOTIFICATION, 0));
            // The job may have ended first, and this start then holds the service up.
            stopIfIdle();
            return START_NOT_STICKY;
        }
        Job job;
        synchronized (JOBS) {
            job = id == null ? null : JOBS.get(id);
        }
        if (job == null) {
            stopIfIdle();
            return START_NOT_STICKY;
        }
        // Every startForegroundService needs its startForeground, so the newest job leads.
        synchronized (this) {
            channel(job.notice);
            try {
                ServiceCompat.startForeground(this, job.notificationId, progress(job), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } catch (RuntimeException e) {
                // e.g. Android 15+ once the day's data-sync time is used up: the job fails, nothing sent.
                synchronized (job) {
                    job.status = "failed";
                    job.code = "upload_not_allowed";
                }
                job.close();
                // This job posted nothing, so one under its id is a killed process's.
                notifications().cancel(job.notificationId);
                emit(job);
                stopIfIdle();
                return START_NOT_STICKY;
            }
            foreground = job;
            holdWake();
        }
        io.execute(() -> run(job));
        // A killed process loses its jobs; restarting with none would only flash a notification.
        return START_NOT_STICKY;
    }

    // Android 15+ stops a data-sync service after its daily time and wants it gone within seconds; the
    // uploads end as failed, not as the user's cancel.
    @Override
    public void onTimeout(int startId, int fgsType) {
        synchronized (JOBS) {
            for (Job job : JOBS.values()) {
                if (!"uploading".equals(job.status) || job.cancelled) continue;
                job.timedOut = true;
                cancel(job.id, true);
            }
        }
        synchronized (this) {
            timedOut = true;
            foreground = null;
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
            releaseWake();
            stopSelf();
        }
    }

    @Override
    public void onDestroy() {
        io.shutdownNow();
        releaseWake();
        super.onDestroy();
    }

    // A cancel is ignored once every file byte is sent, bar Android's time limit (see cancel), so the
    // steps after it still run.
    private void run(Job job) {
        try {
            runSteps(job);
        } finally {
            synchronized (job) {
                if ("uploading".equals(job.status)) job.status = "failed";
            }
            job.close();
            emit(job);
            finish(job);
        }
    }

    private void runSteps(Job job) {
        boolean failed = false;
        for (Step step : job.steps) {
            if (failed && !step.always) continue;
            if (job.cancelled && !step.always) {
                if (!step.optional) failed = true;
                continue;
            }
            AtomicBoolean mismatch = new AtomicBoolean(false);
            try {
                int status = send(job, step, mismatch);
                if (status >= 200 && status < 300) continue;
            } catch (Exception e) {
                synchronized (job) {
                    if (!step.optional && !failed && job.answerStatus == null) {
                        job.code = mismatch.get() ? "pin_mismatch" : "offline";
                    }
                }
            }
            if (!step.optional) failed = true;
        }
        synchronized (job) {
            if (job.timedOut && failed) job.code = "upload_time_limit";
            job.status = !failed ? "done" : job.cancelled && !job.timedOut ? "cancelled" : "failed";
        }
    }

    // Sends one step and returns its status; a failing non-optional answer is kept on the job.
    private int send(Job job, Step step, AtomicBoolean mismatch) throws Exception {
        HttpsURLConnection conn = CompanionPlugin.openPinned(step.url, step.method, step.headers, job.pin, mismatch);
        if (step.file != null) job.conn = conn;
        try {
            if (job.cancelled && !step.always) throw new IOException("Upload cancelled");
            conn.setReadTimeout(READ_TIMEOUT_MS);
            if (step.file != null) {
                sendFile(job, step, conn);
            } else if (step.body != null) {
                conn.setDoOutput(true);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(step.body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = conn.getResponseCode();
            String body = CompanionPlugin.readAll(status >= 400 ? conn.getErrorStream() : conn.getInputStream());
            if ((status < 200 || status >= 300) && !step.optional) {
                synchronized (job) {
                    if (job.answerStatus == null && job.code == null) {
                        job.answerStatus = status;
                        job.answerBody = body;
                    }
                }
            }
            return status;
        } finally {
            job.conn = null;
            conn.disconnect();
        }
    }

    // Chunked, never the provider's size: a stale one fails a fixed-length write partway.
    private void sendFile(Job job, Step step, HttpsURLConnection conn) throws IOException {
        conn.setDoOutput(true);
        conn.setChunkedStreamingMode(64 * 1024);
        try (InputStream in = step.file) {
            // Closed only after the last byte: closing ends the body, and the desktop takes a partial file as whole.
            OutputStream out = conn.getOutputStream();
            byte[] buf = new byte[64 * 1024];
            long reported = job.sent;
            int n;
            while ((n = in.read(buf)) != -1) {
                if (job.cancelled) throw new IOException("Upload cancelled");
                out.write(buf, 0, n);
                job.sent += n;
                if (job.sent - reported >= PROGRESS_STEP) {
                    reported = job.sent;
                    emit(job);
                    long now = System.currentTimeMillis();
                    if (now - job.notifiedAt >= NOTIFY_EVERY_MS) {
                        job.notifiedAt = now;
                        notifications().notify(job.notificationId, progress(job));
                    }
                }
            }
            out.close();
        }
        if (step == job.lastFile) {
            synchronized (job) {
                if (!job.cancelled) job.committed = true;
            }
            // Cancel goes from the page and the notification now that it would do nothing.
            if (job.committed) {
                emit(job);
                notifications().notify(job.notificationId, progress(job));
            }
        }
    }

    // Swaps the ended job's notification for its outcome (none when cancelled), handing the foreground
    // to another running job or leaving it once none runs.
    private synchronized void finish(Job job) {
        if (timedOut) {
            if (!"cancelled".equals(job.status)) notifications().notify(job.notificationId, outcome(job));
            else notifications().cancel(job.notificationId);
            return;
        }
        Job next = null;
        synchronized (JOBS) {
            for (Job other : JOBS.values()) if ("uploading".equals(other.status)) next = other;
        }
        if (foreground == job && next != null) {
            try {
                ServiceCompat.startForeground(this, next.notificationId, progress(next), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } catch (RuntimeException e) {
                // Android refused, as in onStartCommand; the next job, already sending, goes on without it
            }
            foreground = next;
        } else if (next == null) {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH);
            foreground = null;
        }
        if ("cancelled".equals(job.status)) notifications().cancel(job.notificationId);
        else notifications().notify(job.notificationId, outcome(job));
        if (next == null) {
            releaseWake();
            stopNewest();
        }
    }

    // A killed process leaves a running job's notification up. Ids restart with the process, so one a job here owns stays.
    private void dropOrphan(int notificationId) {
        synchronized (JOBS) {
            for (Job job : JOBS.values()) if (job.notificationId == notificationId) return;
        }
        notifications().cancel(notificationId);
    }

    private void stopIfIdle() {
        synchronized (JOBS) {
            for (Job job : JOBS.values()) if ("uploading".equals(job.status)) return;
        }
        stopNewest();
    }

    // A job started while this one ended has a newer start id, so the service stays up for it.
    private void stopNewest() {
        stopSelfResult(lastStartId);
    }

    private Notification progress(Job job) {
        Intent cancel = new Intent(this, UploadService.class)
            .setAction(ACTION_CANCEL)
            .putExtra(EXTRA_ID, job.id)
            .putExtra(EXTRA_NOTIFICATION, job.notificationId);
        PendingIntent onCancel = PendingIntent.getService(
            this,
            job.notificationId,
            cancel,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder builder = base(job, job.notice.uploading)
            .setOngoing(true)
            .setOnlyAlertOnce(true);
        if (!job.committed) builder.addAction(0, job.notice.cancel, onCancel);
        if (job.total > 0) {
            builder.setProgress(1000, (int) Math.min(1000, job.sent * 1000 / job.total), false);
        } else {
            builder.setProgress(0, 0, true);
        }
        return builder.build();
    }

    private Notification outcome(Job job) {
        boolean done = "done".equals(job.status);
        return base(job, done ? job.notice.done : job.notice.failed)
            .setSmallIcon(done ? android.R.drawable.stat_sys_upload_done : android.R.drawable.stat_notify_error)
            .setAutoCancel(true)
            .build();
    }

    // Tapping any of them opens the app.
    private NotificationCompat.Builder base(Job job, String title) {
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent onTap = open == null
            ? null
            : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle(title)
            .setContentIntent(onTap)
            .setSilent(true);
    }

    private void channel(Notice notice) {
        if (Build.VERSION.SDK_INT < 26) return;
        // Low: no sound; recreating it renames it to the page's language.
        notifications().createNotificationChannel(new NotificationChannel(CHANNEL, notice.channel, NotificationManager.IMPORTANCE_LOW));
    }

    private NotificationManager notifications() {
        return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    }

    // The CPU keeps sending while the screen is off; Android's daily cap on the service bounds it too.
    private void holdWake() {
        if (wake == null) {
            PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
            wake = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "faststudy:upload");
            wake.setReferenceCounted(false);
        }
        if (!wake.isHeld()) wake.acquire(WAKE_MAX_MS);
    }

    private void releaseWake() {
        if (wake != null && wake.isHeld()) wake.release();
    }
}
