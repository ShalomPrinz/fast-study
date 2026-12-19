package com.faststudy.companion;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.mlkit.vision.barcode.common.Barcode;
import com.google.mlkit.vision.codescanner.GmsBarcodeScanner;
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
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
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
// and installing the desktop's APK.
@CapacitorPlugin(name = "Companion")
public class CompanionPlugin extends Plugin {

    private static final String KEY_ALIAS = "faststudy_pairing";
    private static final String PREFS = "faststudy_secure";
    private static final int CONNECT_TIMEOUT_MS = 5_000;
    private static final int READ_TIMEOUT_MS = 15_000;
    // Downloaded APKs, under the cache dir file_paths.xml exposes to the installer.
    private static final String UPDATES_DIR = "updates";
    private static final String APK_TYPE = "application/vnd.android.package-archive";

    private final ExecutorService io = Executors.newCachedThreadPool();
    private final Map<String, Stream> streams = new ConcurrentHashMap<>();

    // An open stream; `cancelled` stops its io thread even when a close lands before it connects.
    private static final class Stream {
        volatile HttpsURLConnection conn;
        volatile boolean cancelled;
    }

    // A launch after an update (or a cancelled one) no longer needs the APK.
    @Override
    public void load() {
        io.execute(this::clearUpdates);
    }

    @Override
    protected void handleOnDestroy() {
        // Disconnects run on io (a TLS close may hit the network); shutdown() still runs the queued ones.
        for (Stream stream : streams.values()) cancel(stream);
        streams.clear();
        io.shutdown();
    }

    @PluginMethod
    public void scanQr(PluginCall call) {
        GmsBarcodeScannerOptions options = new GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build();
        GmsBarcodeScanner scanner = GmsBarcodeScanning.getClient(getActivity(), options);
        scanner
            .startScan()
            .addOnSuccessListener(barcode -> {
                JSObject ret = new JSObject();
                ret.put("value", barcode.getRawValue());
                call.resolve(ret);
            })
            .addOnCanceledListener(() -> call.reject("Scan cancelled", "cancelled"))
            .addOnFailureListener(e -> call.reject(String.valueOf(e.getMessage()), "scan_failed"));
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
        io.execute(() -> {
            AtomicBoolean mismatch = new AtomicBoolean(false);
            HttpsURLConnection conn = null;
            try {
                conn = open(call, mismatch);
                conn.setReadTimeout(READ_TIMEOUT_MS);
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
            } catch (Exception e) {
                fail(call, e, mismatch);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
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
            } catch (Exception e) {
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
        URL url = new URL(call.getString("url", ""));
        if (!"https".equals(url.getProtocol())) throw new IOException("Only https is allowed");
        String pin = call.getString("pin", "").replace(":", "");
        SSLContext tls = SSLContext.getInstance("TLS");
        tls.init(null, new TrustManager[] { pinned(pin, mismatch) }, null);
        HttpsURLConnection conn = (HttpsURLConnection) url.openConnection();
        conn.setSSLSocketFactory(tls.getSocketFactory());
        // The desktop's cert has no SAN (it is reached by IP), so the pin, not the hostname, is the trust.
        conn.setHostnameVerifier((hostname, session) -> true);
        conn.setConnectTimeout(CONNECT_TIMEOUT_MS);
        conn.setUseCaches(false);
        conn.setRequestMethod(call.getString("method", "GET"));
        JSObject headers = call.getObject("headers", new JSObject());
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

    private static String readAll(InputStream in) throws IOException {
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

    private static void fail(PluginCall call, Exception e, AtomicBoolean mismatch) {
        if (mismatch.get()) call.reject("Server certificate does not match the paired one", "pin_mismatch");
        else call.reject(String.valueOf(e.getMessage()), "offline");
    }

    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format("%02X", b));
        return out.toString();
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
                    startOnUi(settings);
                    ret.put("outcome", "permission_needed");
                    call.resolve(ret);
                    return;
                }
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, APK_TYPE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startOnUi(install);
                ret.put("outcome", "installing");
                call.resolve(ret);
            } catch (Exception e) {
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

    private void startOnUi(Intent intent) {
        getActivity().runOnUiThread(() -> getActivity().startActivity(intent));
    }

    private void clearUpdates() {
        File[] files = new File(getContext().getCacheDir(), UPDATES_DIR).listFiles();
        if (files == null) return;
        for (File file : files) file.delete();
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
