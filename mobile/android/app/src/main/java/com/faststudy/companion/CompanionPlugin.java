package com.faststudy.companion;

import android.content.Context;
import android.app.Activity;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.service.chooser.ChooserResult;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

// The app's native side: the QR scanner, Keystore-backed storage, HTTPS pinned to the desktop's cert,
// what is shared into the app (a text, or files the page uploads by id, sent by UploadService),
// installing the desktop's APK, and opening, sharing or copying a summary into another app.
@CapacitorPlugin(
    name = "Companion",
    permissions = {
        @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" }),
        @Permission(alias = "notifications", strings = { "android.permission.POST_NOTIFICATIONS" })
    }
)
public class CompanionPlugin extends Plugin {

    private static final String KEY_ALIAS = "faststudy_pairing";
    private static final String PREFS = "faststudy_secure";
    // Leaves room for Android's resends of an unanswered connect, at 1 s and 3 s.
    private static final int CONNECT_TIMEOUT_MS = 3_500;
    private static final int READ_TIMEOUT_MS = 15_000;
    // Downloaded APKs, under the cache dir file_paths.xml exposes to the installer.
    private static final String UPDATES_DIR = "updates";
    private static final String APK_TYPE = "application/vnd.android.package-archive";
    // Summaries handed to other apps, under the cache dir file_paths.xml exposes, each in a folder of its own.
    private static final String SHARED_DIR = "shared";
    private static final String PDF_TYPE = "application/pdf";
    private static final String SHARE_PICKED = "com.faststudy.companion.SHARE_PICKED";

    private final ExecutorService io = Executors.newCachedThreadPool();
    private final Map<String, Stream> streams = new ConcurrentHashMap<>();
    // Requests still running, by the id the page may cancel them with; apart from `streams`, which a page closes as one.
    private final Map<String, Stream> requests = new ConcurrentHashMap<>();
    // The last share not yet taken by the page: a text or files; guarded by `this`.
    private String sharedText;
    private JSArray sharedFiles;
    // Files the user shared or picked, by the id the page knows them by; only these can be uploaded.
    private final Map<String, Uri> files = new ConcurrentHashMap<>();

    // An open stream or a running request; `cancelled` stops its io thread even when a close lands before it connects.
    private static final class Stream {
        volatile HttpsURLConnection conn;
        volatile boolean cancelled;
    }

    // Tells this page of each upload job change while it is the open one.
    private final UploadService.Listener jobListener = job -> notifyListeners("uploadJob", job);

    // Android's word on what the user picked in a share sheet `shareFile` opened with `pick`.
    private final BroadcastReceiver picks = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            JSObject picked = pickedIn(intent);
            if (picked != null) notifyListeners("sharePicked", picked);
        }
    };

    // A Wi-Fi came or went, and the network the app's sockets use changed: a Wi-Fi just joined carries them only then.
    private final NetworkWatch wifi = new NetworkWatch();
    private final NetworkWatch active = new NetworkWatch();

    private final class NetworkWatch extends ConnectivityManager.NetworkCallback {
        @Override
        public void onAvailable(Network network) {
            notifyListeners("networkChanged", new JSObject());
        }

        @Override
        public void onLost(Network network) {
            notifyListeners("networkChanged", new JSObject());
        }
    }

    // A launch after an update (or a cancelled one) no longer needs the APK.
    @Override
    public void load() {
        // A call still queued when the plugin is destroyed is dropped, where the default throws: its page is gone.
        ((java.util.concurrent.ThreadPoolExecutor) io).setRejectedExecutionHandler((task, pool) -> {});
        io.execute(this::clearUpdates);
        io.execute(this::purgeShared);
        UploadService.listener = jobListener;
        IntentFilter filter = new IntentFilter(SHARE_PICKED);
        ContextCompat.registerReceiver(getContext(), picks, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
        try {
            NetworkRequest anyWifi = new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build();
            connectivity().registerNetworkCallback(anyWifi, wifi);
            connectivity().registerDefaultNetworkCallback(active);
        } catch (RuntimeException e) {
            // Some Android 11 builds refuse it; thrown out of load(), it would leave the page without the plugin.
        }
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(picks);
        for (NetworkWatch watch : List.of(wifi, active)) {
            try {
                connectivity().unregisterNetworkCallback(watch);
            } catch (RuntimeException e) {
                // never registered
            }
        }
        // Disconnects run on io (a TLS close may hit the network); shutdown() still runs the queued ones.
        for (Stream stream : streams.values()) cancel(stream);
        streams.clear();
        // Uploads go on in UploadService; only this page stops hearing of them, unless a newer one already does.
        if (UploadService.listener == jobListener) UploadService.listener = null;
        io.shutdown();
    }

    @PluginMethod
    public void scanQr(PluginCall call) {
        GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build();
        // Capacitor turns anything thrown out of a call into a crash, and the scanner can throw before it starts.
        try {
            GmsBarcodeScanning.getClient(getActivity(), options)
                .startScan()
                .addOnSuccessListener(barcode -> {
                    JSObject ret = new JSObject();
                    ret.put("value", barcode.getRawValue());
                    call.resolve(ret);
                })
                .addOnCanceledListener(() -> call.reject("Scan cancelled", "cancelled"))
                .addOnFailureListener(e -> call.reject(String.valueOf(e.getMessage()), "scan_failed"));
        } catch (RuntimeException e) {
            call.reject(String.valueOf(e.getMessage()), "scan_failed");
        }
    }

    // False only when no network here can lead to the desktop: mobile data alone, or none at all.
    @PluginMethod
    public void hasLan(PluginCall call) {
        boolean lan;
        try {
            lan = findLan();
        } catch (SocketException | RuntimeException e) {
            // Can't tell: the page tries to connect.
            lan = true;
        }
        JSObject ret = new JSObject();
        ret.put("lan", lan);
        call.resolve(ret);
    }

    // Every network counts, not the active one, which stays mobile data beside a Wi-Fi without internet. A VPN
    // may lead home. The phone's own hotspot is no Network, only an interface that is not mobile data's.
    private boolean findLan() throws SocketException {
        Set<String> mobile = new HashSet<>();
        for (Network network : connectivity().getAllNetworks()) {
            NetworkCapabilities is = connectivity().getNetworkCapabilities(network);
            if (is == null) continue;
            if (
                is.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                is.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) ||
                is.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
            ) return true;
            LinkProperties link = connectivity().getLinkProperties(network);
            if (is.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) && link != null) mobile.add(link.getInterfaceName());
        }
        for (NetworkInterface each : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (mobile.contains(each.getName()) || !each.isUp() || each.isLoopback() || each.isPointToPoint()) continue;
            for (InetAddress address : Collections.list(each.getInetAddresses())) {
                if (address instanceof Inet4Address) return true;
            }
        }
        return false;
    }

    private ConnectivityManager connectivity() {
        return getContext().getSystemService(ConnectivityManager.class);
    }

    // Android 17 (API 37) blocks sockets to LAN addresses until the nearby-devices permission
    // ACCESS_LOCAL_NETWORK is granted; below it nothing is asked. The prompt shows only for an app targeting 37.
    @PluginMethod
    public void ensureLocalNetwork(PluginCall call) {
        if (Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED) {
            resolveLocalNetwork(call, true);
        } else {
            requestPermissionForAlias("localNetwork", call, "localNetworkResult");
        }
    }

    @PermissionCallback
    private void localNetworkResult(PluginCall call) {
        resolveLocalNetwork(call, getPermissionState("localNetwork") == PermissionState.GRANTED);
    }

    private void resolveLocalNetwork(PluginCall call, boolean granted) {
        JSObject ret = new JSObject();
        ret.put("granted", granted);
        call.resolve(ret);
    }

    // Where the user re-enables a permission Android will no longer ask for.
    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        startAndSettle(call, intent, "open_failed");
    }

    // Secure storage: AES-256-GCM under a Keystore key; prefs hold base64(iv):base64(ciphertext).

    @PluginMethod
    public void secureGet(PluginCall call) {
        String key = call.getString("key");
        String stored = prefs().getString(key, null);
        JSObject ret = new JSObject();
        ret.put("value", stored == null ? JSONObject.NULL : decryptOrNull(stored));
        call.resolve(ret);
    }

    @PluginMethod
    public void secureSet(PluginCall call) {
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secretKey());
            byte[] sealed = cipher.doFinal(call.getString("value", "").getBytes(StandardCharsets.UTF_8));
            String stored = b64(cipher.getIV()) + ":" + b64(sealed);
            prefs().edit().putString(call.getString("key"), stored).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()), "storage_failed");
        }
    }

    @PluginMethod
    public void secureRemove(PluginCall call) {
        prefs().edit().remove(call.getString("key")).apply();
        call.resolve();
    }

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey secretKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
            new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generator.generateKey();
    }

    // A value the key cannot open (key lost, or prefs restored from a backup without it) reads as unset.
    private Object decryptOrNull(String stored) {
        try {
            int colon = stored.indexOf(':');
            byte[] iv = Base64.decode(stored.substring(0, colon), Base64.NO_WRAP);
            byte[] sealed = Base64.decode(stored.substring(colon + 1), Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(sealed), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return JSONObject.NULL;
        }
    }

    private static String b64(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }

    // Pinned HTTPS: the server is trusted only when its leaf cert's SHA-256 equals `pin`.

    @PluginMethod
    public void request(PluginCall call) {
        String id = call.getString("id");
        Stream running = new Stream();
        requests.put(id, running);
        io.execute(() -> {
            AtomicBoolean mismatch = new AtomicBoolean(false);
            HttpsURLConnection conn = null;
            try {
                conn = open(call, mismatch);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                running.conn = conn;
                if (running.cancelled) throw new IOException("Request cancelled");
                String body = call.getString("body");
                if (body != null) {
                    conn.setDoOutput(true);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(body.getBytes(StandardCharsets.UTF_8));
                    }
                }
                int status = conn.getResponseCode();
                JSObject ret = head(conn, status);
                InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                // `binary`: a 2xx body as base64, since a UTF-8 string would corrupt image bytes.
                if (call.getBoolean("binary", false) && status >= 200 && status < 300) {
                    ret.put("body", Base64.encodeToString(readBytes(in), Base64.NO_WRAP));
                } else {
                    ret.put("body", readAll(in));
                }
                call.resolve(ret);
            } catch (Throwable e) {
                fail(call, e, mismatch);
            } finally {
                requests.remove(id, running);
                if (conn != null) conn.disconnect();
            }
        });
    }

    // The request then rejects `offline`; one already answered is left as it is.
    @PluginMethod
    public void cancelRequest(PluginCall call) {
        Stream running = requests.remove(call.getString("id"));
        if (running != null) cancel(running);
        call.resolve();
    }

    // Resolves once the response head is in; a 2xx body then arrives as streamData events and ends with
    // one streamEnd, while any other status resolves with its whole body and emits nothing.
    @PluginMethod
    public void openStream(PluginCall call) {
        String id = call.getString("id");
        Stream stream = new Stream();
        Stream previous = streams.put(id, stream);
        if (previous != null) cancel(previous);
        io.execute(() -> {
            AtomicBoolean mismatch = new AtomicBoolean(false);
            HttpsURLConnection conn;
            int status;
            try {
                conn = open(call, mismatch);
                conn.setReadTimeout(0);
                stream.conn = conn;
                if (stream.cancelled) throw new IOException("Stream closed");
                status = conn.getResponseCode();
                if (stream.cancelled) throw new IOException("Stream closed");
            } catch (Throwable e) {
                release(id, stream);
                fail(call, e, mismatch);
                return;
            }
            try {
                JSObject ret = head(conn, status);
                if (status < 200 || status >= 300) {
                    ret.put("body", readAll(conn.getErrorStream()));
                    release(id, stream);
                    call.resolve(ret);
                    return;
                }
                call.resolve(ret);
                pump(id, stream);
            } catch (Exception e) {
                release(id, stream);
            }
        });
    }

    @PluginMethod
    public void closeStream(PluginCall call) {
        Stream stream = streams.remove(call.getString("id"));
        if (stream != null) cancel(stream);
        call.resolve();
    }

    // A reloaded page calls this once before its first stream: the old page's streams have no reader left.
    @PluginMethod
    public void closeAllStreams(PluginCall call) {
        for (String id : streams.keySet()) {
            Stream stream = streams.remove(id);
            if (stream != null) cancel(stream);
        }
        call.resolve();
    }

    // The io thread sees `cancelled` after setting `conn`, or this sees `conn`: either way it stops.
    private void cancel(Stream stream) {
        stream.cancelled = true;
        HttpsURLConnection conn = stream.conn;
        if (conn != null) io.execute(conn::disconnect);
    }

    // Removes the entry only while it is still this stream's, never a newer one under the same id.
    private void release(String id, Stream stream) {
        streams.remove(id, stream);
        HttpsURLConnection conn = stream.conn;
        if (conn != null) conn.disconnect();
    }

    private void pump(String id, Stream stream) {
        HttpsURLConnection conn = stream.conn;
        JSObject end = new JSObject();
        end.put("id", id);
        try (Reader reader = new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8)) {
            char[] buf = new char[4096];
            String carry = "";
            int n;
            while ((n = reader.read(buf)) != -1) {
                String chunk = carry + new String(buf, 0, n);
                // A surrogate pair split across reads waits for its second half.
                carry = Character.isHighSurrogate(chunk.charAt(chunk.length() - 1))
                    ? chunk.substring(chunk.length() - 1)
                    : "";
                chunk = chunk.substring(0, chunk.length() - carry.length());
                if (stream.cancelled) return;
                if (!chunk.isEmpty()) {
                    JSObject data = new JSObject();
                    data.put("id", id);
                    data.put("chunk", chunk);
                    notifyListeners("streamData", data);
                }
            }
        } catch (IOException e) {
            end.put("error", String.valueOf(e.getMessage()));
            end.put("code", "offline");
        } finally {
            release(id, stream);
        }
        // A closed stream ends quietly: its reader is gone, and a read our disconnect broke is no error.
        if (!stream.cancelled) notifyListeners("streamEnd", end);
    }

    private HttpsURLConnection open(PluginCall call, AtomicBoolean mismatch) throws Exception {
        return openPinned(
            call.getString("url", ""),
            call.getString("method", "GET"),
            call.getObject("headers", new JSObject()),
            call.getString("pin", ""),
            mismatch
        );
    }

    static HttpsURLConnection openPinned(String address, String method, JSONObject headers, String pin, AtomicBoolean mismatch)
        throws Exception {
        URL url = new URL(address);
        if (!"https".equals(url.getProtocol())) throw new IOException("Only https is allowed");
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[] { pinned(pin.replace(":", ""), mismatch) }, null);
        HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
        conn.setSSLSocketFactory(tls.getSocketFactory());
        // The desktop's cert has no SAN (it is reached by IP), so the pin, not the hostname, is the trust.
        conn.setHostnameVerifier((hostname, session) -> true);
        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
        conn.setUseCaches(false);
        conn.setRequestMethod(method);
        Iterator<String> names = headers.keys();
        while (names.hasNext()) {
            String name = names.next();
            conn.setRequestProperty(name, headers.getString(name));
        }
        return conn;
    }

    private static X509TrustManager pinned(String pin, AtomicBoolean mismatch) {
        return new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("Client certificates are not accepted");
            }

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (chain == null || chain.length == 0) throw new CertificateException("No server certificate");
                String actual;
                try {
                    actual = hex(MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()));
                } catch (Exception e) {
                    throw new CertificateException(e);
                }
                if (!actual.equalsIgnoreCase(pin)) {
                    mismatch.set(true);
                    throw new CertificateException("Server certificate does not match the paired one");
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
    }

    private static JSObject head(HttpURLConnection conn, int status) {
        JSObject headers = new JSObject();
        for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
            if (entry.getKey() == null) continue; // the status line
            headers.put(entry.getKey().toLowerCase(Locale.ROOT), String.join(", ", entry.getValue()));
        }
        JSObject ret = new JSObject();
        ret.put("status", status);
        ret.put("headers", headers);
        return ret;
    }

    static String readAll(InputStream in) throws IOException {
        return new String(readBytes(in), StandardCharsets.UTF_8);
    }

    private static byte[] readBytes(InputStream in) throws IOException {
        if (in == null) return new byte[0];
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = stream.read(buf)) != -1) out.write(buf, 0, n);
            return out.toByteArray();
        }
    }

    private static void fail(PluginCall call, Throwable e, AtomicBoolean mismatch) {
        if (mismatch.get()) call.reject("Server certificate does not match the paired one", "pin_mismatch");
        else call.reject(String.valueOf(e.getMessage()), "offline");
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format("%02X", b));
        return out.toString();
    }

    // BridgeActivity hands the launch intent here too; one reopened from recents is an old share, not a new one.
    @Override
    protected void handleOnNewIntent(Intent intent) {
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        try {
            if (keepShared(intent)) notifyListeners("shared", new JSObject());
        } catch (RuntimeException e) {
            // another app's share, which may hold anything: one that cannot be read is no share
        }
    }

    private synchronized boolean keepShared(Intent intent) {
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return false;
        List<Uri> uris = streamsOf(intent);
        if (!uris.isEmpty()) {
            sharedFiles = describe(uris);
            sharedText = null;
            return true;
        }
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        if (text == null) return false;
        sharedText = text;
        sharedFiles = null;
        return true;
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> streamsOf(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> many = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) for (Uri uri : many) if (uri != null) uris.add(uri);
        } else {
            Uri one = Build.VERSION.SDK_INT >= 33
                ? intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class)
                : intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) uris.add(one);
        }
        return uris;
    }

    // Each file as {id, name, size, type}; `size` and `type` are null when the provider does not say.
    private JSArray describe(List<Uri> uris) {
        ContentResolver resolver = getContext().getContentResolver();
        JSArray out = new JSArray();
        for (Uri uri : uris) {
            String id = UUID.randomUUID().toString();
            files.put(id, uri);
            JSObject file = new JSObject();
            file.put("id", id);
            Object name = JSONObject.NULL;
            Object size = JSONObject.NULL;
            Object type = JSONObject.NULL;
            try (Cursor cursor = resolver.query(uri, null, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int n = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    int z = cursor.getColumnIndex(OpenableColumns.SIZE);
                    if (n >= 0 && !cursor.isNull(n)) name = cursor.getString(n);
                    if (z >= 0 && !cursor.isNull(z)) size = cursor.getLong(z);
                }
            } catch (Exception e) {
                // an unreadable provider still lists the file by its path; its upload then fails
            }
            try {
                String known = resolver.getType(uri);
                if (known != null) type = known;
            } catch (RuntimeException e) {
                // as above
            }
            if (name == JSONObject.NULL && uri.getLastPathSegment() != null) name = uri.getLastPathSegment();
            file.put("name", name);
            file.put("size", size);
            file.put("type", type);
            out.put(file);
        }
        return out;
    }

    @PluginMethod
    public void takeShared(PluginCall call) {
        String text;
        JSArray shared;
        synchronized (this) {
            text = sharedText;
            shared = sharedFiles;
            sharedText = null;
            sharedFiles = null;
        }
        JSObject ret = new JSObject();
        ret.put("text", text == null ? JSONObject.NULL : text);
        ret.put("files", shared == null ? JSONObject.NULL : shared);
        call.resolve(ret);
    }

    // Android's own picker: the app gets read access to the chosen files only, and no storage permission.
    @PluginMethod
    public void pickFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(call, intent, "picked");
        } catch (RuntimeException e) {
            // e.g. a phone whose picker is disabled
            call.reject(String.valueOf(e.getMessage()), "pick_failed");
        }
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            call.reject("Pick cancelled", "cancelled");
            return;
        }
        List<Uri> uris = new ArrayList<>();
        ClipData clip = data.getClipData();
        if (clip != null) for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
        else if (data.getData() != null) uris.add(data.getData());
        JSObject ret = new JSObject();
        ret.put("files", describe(uris));
        call.resolve(ret);
    }

    // Hands an upload's steps to UploadService, which runs them even once the app is closed. Android 13+
    // asks for notifications first; a refusal still uploads, with no notification shown.
    @PluginMethod
    public void startUploadJob(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsResult");
        } else {
            startJob(call);
        }
    }

    @PermissionCallback
    private void notificationsResult(PluginCall call) {
        startJob(call);
    }

    // Off the UI and plugin threads: a cloud provider may block an open until it has fetched the file.
    private void startJob(PluginCall call) {
        io.execute(() -> openAndStart(call));
    }

    private void openAndStart(PluginCall call) {
        List<UploadService.Step> steps = new ArrayList<>();
        UploadService.Job job = null;
        try {
            JSArray wire = call.getArray("steps", new JSArray());
            for (int i = 0; i < wire.length(); i++) {
                JSONObject from = wire.getJSONObject(i);
                UploadService.Step step = new UploadService.Step();
                step.method = from.getString("method");
                step.url = from.getString("url");
                step.headers = from.optJSONObject("headers") == null ? new JSONObject() : from.getJSONObject("headers");
                step.body = from.isNull("body") ? null : from.optString("body", null);
                step.optional = from.optBoolean("optional", false);
                step.always = from.optBoolean("always", false);
                String fileId = from.isNull("fileId") ? null : from.optString("fileId", null);
                steps.add(step);
                if (fileId != null) {
                    Uri uri = files.get(fileId);
                    InputStream in = uri == null ? null : openOrNull(uri);
                    if (in == null) {
                        closeFiles(steps);
                        call.reject("File cannot be read", uri == null ? "file_unknown" : "file_unreadable");
                        return;
                    }
                    step.file = in;
                }
            }
            UploadService.Notice notice = new UploadService.Notice();
            JSObject words = call.getObject("notice", new JSObject());
            notice.channel = words.optString("channel", "");
            notice.uploading = words.optString("uploading", "");
            notice.done = words.optString("done", "");
            notice.failed = words.optString("failed", "");
            notice.cancel = words.optString("cancel", "");
            job = new UploadService.Job(
                call.getString("id", UUID.randomUUID().toString()),
                call.getString("meta", ""),
                call.getString("pin", ""),
                steps,
                call.getData().optLong("total", -1),
                notice
            );
            UploadService.start(getContext(), job);
            call.resolve();
        } catch (Exception e) {
            // start() closed its files already; a failure before it left them open.
            if (job == null) closeFiles(steps);
            call.reject(String.valueOf(e.getMessage()), "upload_start_failed");
        }
    }

    // Opened now, while the app's screen still holds the file's read grant: a shared file's ends with
    // the app's task, and an open stream outlives it.
    private InputStream openOrNull(Uri uri) {
        try {
            return getContext().getContentResolver().openInputStream(uri);
        } catch (Exception e) {
            return null;
        }
    }

    private static void closeFiles(List<UploadService.Step> steps) {
        for (UploadService.Step step : steps) {
            if (step.file == null) continue;
            try {
                step.file.close();
            } catch (IOException e) {
                // nothing left to read from it
            }
        }
    }

    @PluginMethod
    public void cancelUploadJob(PluginCall call) {
        UploadService.cancel(call.getString("id", ""));
        call.resolve();
    }

    // Every upload this process ran, oldest first, ended ones included.
    @PluginMethod
    public void uploadJobs(PluginCall call) {
        JSArray jobs = new JSArray();
        for (JSObject job : UploadService.list()) jobs.put(job);
        JSObject ret = new JSObject();
        ret.put("jobs", jobs);
        call.resolve(ret);
    }

    @PluginMethod
    public void appVersion(PluginCall call) {
        try {
            PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("version", info.versionName == null ? "0.0.0" : info.versionName);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject(String.valueOf(e.getMessage()), "version_unknown");
        }
    }

    // Downloads the APK like `request` (same pin, same headers) into cache/updates, then opens the
    // installer. Without the grant to install apps it opens that setting and resolves
    // `permission_needed` instead. A non-2xx resolves with its text body.
    @PluginMethod
    public void installApk(PluginCall call) {
        io.execute(() -> {
            AtomicBoolean mismatch = new AtomicBoolean(false);
            HttpsURLConnection conn = null;
            try {
                conn = open(call, mismatch);
                conn.setReadTimeout(READ_TIMEOUT_MS);
                int status = conn.getResponseCode();
                JSObject ret = head(conn, status);
                if (status < 200 || status >= 300) {
                    ret.put("body", readAll(conn.getErrorStream()));
                    call.resolve(ret);
                    return;
                }
                File apk = download(conn);
                if (!getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent settings = new Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName())
                    );
                    ret.put("outcome", "permission_needed");
                    startAndSettle(call, settings, "install_failed", ret);
                    return;
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, APK_TYPE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                ret.put("outcome", "installing");
                startAndSettle(call, install, "install_failed", ret);
            } catch (Throwable e) {
                fail(call, e, mismatch);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    // Replaces any earlier download; a body shorter than its Content-Length is a broken transfer.
    private File download(HttpsURLConnection conn) throws IOException {
        clearUpdates();
        File dir = new File(getContext().getCacheDir(), UPDATES_DIR);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        File part = new File(dir, "FastStudy-Companion.apk.part");
        File apk = new File(dir, "FastStudy-Companion.apk");
        long expected = conn.getContentLengthLong();
        long written = 0;
        try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                written += n;
            }
        }
        if (expected >= 0 && written != expected) {
            part.delete();
            throw new IOException("APK download ended early");
        }
        if (!part.renameTo(apk)) throw new IOException("Cannot save the APK");
        return apk;
    }

    private void clearUpdates() {
        File[] files = new File(getContext().getCacheDir(), UPDATES_DIR).listFiles();
        if (files == null) return;
        for (File file : files) file.delete();
    }

    // Writes the page's PDF to cache/shared and opens Android's chooser on it, so the user picks the
    // app. Rejects `no_app` when no installed app views a PDF.
    @PluginMethod
    public void openPdf(PluginCall call) {
        String data = call.getString("data");
        String name = new File(call.getString("name", "summary.pdf")).getName();
        if (data == null || name.isEmpty()) {
            call.reject("No PDF to open", "bad_request");
            return;
        }
        io.execute(() -> {
            try {
                Uri uri = writeShared(name, Base64.decode(data, Base64.DEFAULT));
                Intent view = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, PDF_TYPE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                // Needs the <queries> entry in the manifest to see other apps (Android 11+).
                if (getContext().getPackageManager().queryIntentActivities(view, 0).isEmpty()) {
                    call.reject("No app opens a PDF", "no_app");
                    return;
                }
                startAndSettle(call, Intent.createChooser(view, null), "open_failed");
            } catch (Throwable e) {
                call.reject(String.valueOf(e.getMessage()), "open_failed");
            }
        });
    }

    // Deletes what cache/shared has held for over a day.
    private void purgeShared() {
        long dayAgo = System.currentTimeMillis() - 24 * 60 * 60 * 1000L;
        File[] entries = new File(getContext().getCacheDir(), SHARED_DIR).listFiles();
        if (entries == null) return;
        for (File entry : entries) {
            if (entry.lastModified() >= dayAgo) continue;
            File[] files = entry.listFiles(); // null for a loose file
            if (files != null) for (File file : files) file.delete();
            entry.delete();
        }
    }

    // Writes the file to a new folder of cache/shared and returns the URI another app reads it by. Earlier
    // files stay a day, since the app that got one may read it long after.
    private Uri writeShared(String name, byte[] bytes) throws IOException {
        File root = new File(getContext().getCacheDir(), SHARED_DIR);
        purgeShared();
        File dir = new File(root, UUID.randomUUID().toString());
        if (!dir.mkdirs()) throw new IOException("Cannot create " + dir);
        File shared = new File(dir, name);
        try (OutputStream out = new FileOutputStream(shared)) {
            out.write(bytes);
        }
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", shared);
    }

    // Shares a file of the page's bytes: straight to the component `app` (rejecting `no_app` once it is
    // gone), else through Android's share sheet, whose pick, with `pick`, comes as a `sharePicked` event.
    @PluginMethod
    public void shareFile(PluginCall call) {
        String data = call.getString("data");
        String type = call.getString("type");
        String app = call.getString("app");
        boolean pick = Boolean.TRUE.equals(call.getBoolean("pick", false));
        String name = new File(call.getString("name", "")).getName();
        if (data == null || type == null || name.isEmpty()) {
            call.reject("No file to share", "bad_request");
            return;
        }
        io.execute(() -> {
            try {
                Uri uri = writeShared(name, Base64.decode(data, Base64.DEFAULT));
                Intent send = new Intent(Intent.ACTION_SEND)
                    .setType(type)
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                // Lets the sheet itself read the file, for its preview.
                send.setClipData(ClipData.newRawUri(null, uri));
                if (app != null) {
                    // A task of its own, as the sheet starts one, so FastStudy stays where it was.
                    send.setComponent(ComponentName.unflattenFromString(app))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT | Intent.FLAG_ACTIVITY_MULTIPLE_TASK);
                    startAndSettle(call, send, "share_failed");
                    return;
                }
                // FastStudy takes shares itself, so it would list itself.
                ComponentName[] self = { new ComponentName(getContext(), MainActivity.class) };
                Intent chooser = Intent.createChooser(send, null, pick ? pickSender().getIntentSender() : null)
                    .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, self);
                startAndSettle(call, chooser, "share_failed");
            } catch (Throwable e) {
                call.reject(String.valueOf(e.getMessage()), "share_failed");
            }
        });
    }

    // Mutable, since Android adds the pick to it; held to this app by its package.
    private PendingIntent pickSender() {
        int mutable = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        Intent picked = new Intent(SHARE_PICKED).setPackage(getContext().getPackageName());
        return PendingIntent.getBroadcast(getContext(), 0, picked, PendingIntent.FLAG_UPDATE_CURRENT | mutable);
    }

    // `{copied}` for the sheet's own Copy, which Android reports from 15 on, `{app, name, target}` for an
    // app, or null for anything else.
    @SuppressWarnings("deprecation")
    private JSObject pickedIn(Intent intent) {
        ComponentName app = intent.getParcelableExtra(Intent.EXTRA_CHOSEN_COMPONENT);
        if (Build.VERSION.SDK_INT >= 35) {
            ChooserResult result = intent.getParcelableExtra(Intent.EXTRA_CHOOSER_RESULT, ChooserResult.class);
            if (result != null) {
                if (result.getType() == ChooserResult.CHOOSER_RESULT_COPY) return new JSObject().put("copied", true);
                app = result.getSelectedComponent();
            }
        }
        if (app == null) return null;
        try {
            // Both reads need the <queries> entry in the manifest to see the app (Android 11+).
            PackageManager packages = getContext().getPackageManager();
            String name = packages.getApplicationInfo(app.getPackageName(), 0).loadLabel(packages).toString();
            String target = packages.getActivityInfo(app, 0).loadLabel(packages).toString();
            JSObject picked = new JSObject();
            picked.put("app", app.flattenToString());
            picked.put("name", name);
            // The sheet's second line, where one app offers several things, such as Drive's copy.
            Intent offers = new Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(app.getPackageName());
            boolean several = packages.queryIntentActivities(offers, 0).size() > 1;
            picked.put("target", several && !target.equals(name) ? target : JSONObject.NULL);
            return picked;
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }

    // Copies a text and, given `url`, opens that https page to paste it into: in the browser, or in the
    // app that claims the address.
    @PluginMethod
    public void copyText(PluginCall call) {
        String text = call.getString("text");
        String url = call.getString("url");
        if (text == null || (url != null && !url.startsWith("https://"))) {
            call.reject("No text to copy or page to open", "bad_request");
            return;
        }
        try {
            ClipboardManager clipboard = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            clipboard.setPrimaryClip(ClipData.newPlainText(null, text));
        } catch (RuntimeException e) {
            // A text over Android's limit for one transfer, about 1 MB.
            call.reject(String.valueOf(e.getMessage()), "copy_failed");
            return;
        }
        if (url == null) call.resolve();
        else startAndSettle(call, new Intent(Intent.ACTION_VIEW, Uri.parse(url)), "open_failed");
    }

    private void startAndSettle(PluginCall call, Intent intent, String failCode) {
        startAndSettle(call, intent, failCode, new JSObject());
    }

    private void startAndSettle(PluginCall call, Intent intent, String failCode, JSObject answer) {
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(intent);
                call.resolve(answer);
            } catch (ActivityNotFoundException e) {
                call.reject(String.valueOf(e.getMessage()), "no_app");
            } catch (RuntimeException e) {
                call.reject(String.valueOf(e.getMessage()), failCode);
            }
        });
    }

    @PluginMethod
    public void deviceName(PluginCall call) {
        String model = Build.MODEL == null ? "" : Build.MODEL;
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER;
        String name = model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT))
            ? model
            : (maker + " " + model).trim();
        if (name.isEmpty()) name = "Phone";
        JSObject ret = new JSObject();
        ret.put("name", name.length() > 60 ? name.substring(0, 60) : name);
        call.resolve(ret);
    }
}
