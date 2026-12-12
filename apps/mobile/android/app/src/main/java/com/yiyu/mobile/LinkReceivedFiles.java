package com.yiyu.mobile;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Log;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Locale;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

/** Foreground and background use the same destination and durable receipt for each offer. */
final class LinkReceivedFiles {
    private static final long KEEP_MS = 7 * 86_400_000L;
    private static final ScheduledExecutorService OUTBOX = Executors.newSingleThreadScheduledExecutor();
    private static ScheduledFuture<?> pending;
    private static final Object LOCK = new Object();

    static SharedPreferences store(Context context, JSONObject cfg, String kind) {
        return context.getSharedPreferences("yiyu_link_file_" + kind + "_" + cfg.optString("space") + "_" + cfg.optString("device"), Context.MODE_PRIVATE);
    }

    static String save(Context context, JSONObject cfg, LinkFileOffer offer, InputStream source) throws Exception {
        // Serialize allocation and commit, including a foreground save racing an in-flight background download.
        synchronized (LOCK) {
            requireActive(context, cfg, offer);
            SharedPreferences rows = store(context, cfg, "receipts");
            JSONObject row = read(rows, offer.id());
            if (row != null && !offer.equals(offer(row))) throw new IOException("transfer metadata changed");
            if (row == null) {
                row = new JSONObject().put("route", offer.route()).put("payload", offer.payload()).put("at", System.currentTimeMillis());
                Uri allocated = allocate(context, offer);
                row.put("uri", allocated.toString());
                try { write(rows, offer.id(), row); }
                catch (Exception unavailable) {
                    if ("content".equals(allocated.getScheme())) context.getContentResolver().delete(allocated, null, null);
                    throw unavailable;
                }
            }
            Uri uri = Uri.parse(row.getString("uri"));
            if (!row.optBoolean("written")) {
                writeContents(context, uri, offer, source);
                row.put("written", true);
                write(rows, offer.id(), row);
            }
            requireActive(context, cfg, offer);
            if (!row.optBoolean("saved")) publish(context, uri, offer);
            try { recordPublication(context, cfg, rows, row, offer); }
            catch (Exception unavailable) { Log.w("YiyuLink", "File saved; receipt will be recovered"); }
            store(context, cfg, "pending").edit().remove(offer.id()).apply();
            schedule(context, 0);
            return openableUri(context, uri);
        }
    }

    private static void recordPublication(Context context, JSONObject cfg, SharedPreferences rows, JSONObject row, LinkFileOffer offer) throws Exception {
        row.put("saved", true);
        if (!row.optBoolean("delivered") && !row.has("envelope")) {
            JSONObject payload = new JSONObject().put("type", "file_status").put("file", offer.id()).put("state", "verified")
                .put("text", "接收设备已自动落盘保存。");
            row.put("envelope", LinkBackgroundClient.sealPayload(context, cfg, offer.from(), payload, KEEP_MS));
        }
        write(rows, offer.id(), row);
    }

    private static LinkFileOffer offer(JSONObject row) throws Exception { return LinkFileOffer.parse(row.getJSONObject("route"), row.getJSONObject("payload")); }

    private static void requireActive(Context context, JSONObject cfg, LinkFileOffer offer) throws IOException {
        if (offer.expires() <= System.currentTimeMillis() || LinkFileInbox.cancelled(context, cfg, offer.id(), offer.from())
                || !LinkBackgroundClient.fileConfigActive(context, cfg, offer)) throw new IOException("transfer authorization ended");
    }

    private static Uri allocate(Context context, LinkFileOffer offer) throws IOException {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, offer.name());
            values.put(MediaStore.Downloads.MIME_TYPE, offer.mime().trim().isEmpty() ? "application/octet-stream" : offer.mime());
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/一隅");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("cannot allocate download");
            return uri;
        }
        File downloads = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (downloads == null) throw new IOException("download directory unavailable");
        File dir = new File(new File(downloads, "一隅"), offer.id());
        if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException("download directory unavailable");
        return Uri.fromFile(new File(dir, offer.name()));
    }

    private static File legacyStage(Uri uri) {
        File target = new File(uri.getPath());
        return new File(target.getParentFile(), ".receiving".equals(target.getName()) ? ".receiving.tmp" : ".receiving");
    }

    private static String openableUri(Context context, Uri uri) {
        return "file".equals(uri.getScheme())
            ? FileProvider.getUriForFile(context, context.getPackageName() + ".link-files", new File(uri.getPath())).toString()
            : uri.toString();
    }

    private static void writeContents(Context context, Uri uri, LinkFileOffer offer, InputStream input) throws Exception {
        if ("file".equals(uri.getScheme())) {
            try (FileOutputStream out = new FileOutputStream(legacyStage(uri))) {
                copyVerified(input, out, offer);
                out.getFD().sync();
            }
        } else {
            ParcelFileDescriptor descriptor = context.getContentResolver().openFileDescriptor(uri, "rwt");
            if (descriptor == null) throw new IOException("cannot open download");
            try (ParcelFileDescriptor.AutoCloseOutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(descriptor)) {
                copyVerified(input, out, offer);
                out.getFD().sync();
            }
        }
    }

    private static void copyVerified(InputStream input, OutputStream output, LinkFileOffer offer) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] bytes = new byte[64 * 1024];
        long size = 0;
        int count;
        while ((count = input.read(bytes)) != -1) {
            size += count;
            if (size > offer.size()) throw new IOException("file exceeds verified size");
            digest.update(bytes, 0, count);
            output.write(bytes, 0, count);
        }
        if (size != offer.size() || !hex(digest.digest()).equals(offer.digest())) throw new IOException("file digest mismatch");
    }

    static String hex(byte[] digest) {
        StringBuilder out = new StringBuilder(digest.length * 2);
        for (byte value : digest) out.append(String.format(Locale.ROOT, "%02x", value & 0xff));
        return out.toString();
    }

    private static void publish(Context context, Uri uri, LinkFileOffer offer) throws IOException {
        if ("file".equals(uri.getScheme())) {
            File target = new File(uri.getPath());
            if (!target.isFile() && !legacyStage(uri).renameTo(target) || target.length() != offer.size()) throw new IOException("cannot publish download");
            return;
        }
        if (Build.VERSION.SDK_INT < 29) throw new IOException("download provider unavailable");
        ContentResolver resolver = context.getContentResolver();
        ContentValues visible = new ContentValues();
        visible.put(MediaStore.Downloads.IS_PENDING, 0);
        if (resolver.update(uri, visible, null, null) != 1 && !published(resolver, uri, offer.size())) throw new IOException("cannot publish download");
    }

    private static boolean published(ContentResolver resolver, Uri uri, long bytes) {
        if ("file".equals(uri.getScheme())) {
            File target = new File(uri.getPath());
            return target.isFile() && target.length() == bytes;
        }
        if (Build.VERSION.SDK_INT < 29) return false;
        try (Cursor cursor = resolver.query(uri, new String[]{MediaStore.Downloads.IS_PENDING, MediaStore.Downloads.SIZE}, null, null, null)) {
            return cursor != null && cursor.moveToFirst() && cursor.getInt(0) == 0 && cursor.getLong(1) == bytes;
        }
    }

    static String receipts(Context context, String space, String device) {
        synchronized (LOCK) {
            JSONObject cfg = LinkBackgroundClient.readConfig(context);
            if (cfg == null || !cfg.optString("space").equals(space) || !cfg.optString("device").equals(device)) return "[]";
            JSONArray receipts = new JSONArray();
            for (JSONObject row : records(store(context, cfg, "receipts"))) try {
                LinkFileOffer offer = offer(row);
                String target = row.getString("uri");
                if (!row.optBoolean("saved") && (!row.optBoolean("written") || !published(context.getContentResolver(), Uri.parse(target), offer.size()))) continue;
                receipts.put(new JSONObject().put("route", row.getJSONObject("route")).put("payload", row.getJSONObject("payload"))
                    .put("savedPath", openableUri(context, Uri.parse(target))).put("at", row.getLong("at")));
            } catch (Exception ignored) { }
            return receipts.toString();
        }
    }

    static String savedPath(Context context, JSONObject cfg, LinkFileOffer offer) throws Exception {
        synchronized (LOCK) {
            JSONObject row = read(store(context, cfg, "receipts"), offer.id());
            if (row == null || !offer.equals(offer(row)) || !row.optBoolean("written")) return null;
            String uri = row.getString("uri");
            return row.optBoolean("saved") || published(context.getContentResolver(), Uri.parse(uri), offer.size()) ? uri : null;
        }
    }

    private static ArrayList<JSONObject> records(SharedPreferences rows) {
        ArrayList<JSONObject> records = new ArrayList<>();
        for (Object raw : rows.getAll().values()) if (raw instanceof String text) try { records.add(new JSONObject(text)); } catch (Exception ignored) { }
        records.sort(Comparator.comparingLong(row -> row.optLong("at")));
        return records;
    }

    private static JSONObject read(SharedPreferences rows, String id) throws Exception {
        String raw = rows.getString(id, null);
        return raw == null ? null : new JSONObject(raw);
    }

    private static void write(SharedPreferences rows, String id, JSONObject row) throws IOException {
        if (!rows.edit().putString(id, row.toString()).commit()) throw new IOException("could not save transfer journal");
    }

    static void schedule(Context context, long delay) {
        Context app = context.getApplicationContext();
        synchronized (OUTBOX) {
            if (pending != null && !pending.isDone()) return;
            pending = OUTBOX.schedule(() -> {
                synchronized (OUTBOX) { pending = null; }
                try { flush(app); }
                catch (Exception error) { Log.w("YiyuLink", "File receipt deferred"); schedule(app, 5_000); }
            }, delay, TimeUnit.MILLISECONDS);
        }
    }

    private static void flush(Context context) throws Exception {
        JSONObject cfg = LinkBackgroundClient.readConfig(context);
        if (cfg == null) return;
        SharedPreferences rows = store(context, cfg, "receipts");
        for (JSONObject snapshot : records(rows)) {
            LinkFileOffer offer = offer(snapshot);
            if (snapshot.optLong("at") + KEEP_MS <= System.currentTimeMillis()) {
                synchronized (LOCK) { rows.edit().remove(offer.id()).apply(); }
                continue;
            }
            if (!LinkBackgroundClient.fileConfigActive(context, cfg, offer)) continue;
            JSONObject envelope = snapshot.optJSONObject("envelope");
            if (envelope == null && snapshot.optBoolean("written") && !snapshot.optBoolean("delivered")) {
                // Recover an already published item. A pending item still needs a current authorized receive.
                synchronized (LOCK) {
                    JSONObject row = read(rows, offer.id());
                    if (row != null && (row.optBoolean("saved") || published(context.getContentResolver(), Uri.parse(row.getString("uri")), offer.size()))) {
                        recordPublication(context, cfg, rows, row, offer);
                        envelope = row.optJSONObject("envelope");
                    }
                }
            }
            if (envelope == null || envelope.optLong("expires") <= System.currentTimeMillis()) continue;
            LinkBackgroundClient.sendEnvelope(cfg, envelope);
            synchronized (LOCK) {
                JSONObject latest = read(rows, offer.id());
                if (latest == null || latest.optBoolean("delivered")) continue;
                latest.remove("envelope");
                latest.put("delivered", true);
                write(rows, offer.id(), latest);
            }
            try { LinkBackgroundClient.fileCall(cfg, "file_close", offer.id(), -1); } catch (Exception ignored) { }
        }
    }
}
