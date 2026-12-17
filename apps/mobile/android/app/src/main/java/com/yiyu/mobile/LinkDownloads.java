package com.yiyu.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.Settings;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import android.util.Base64;
import android.webkit.WebView;
import android.widget.Toast;
import java.io.File;
import java.io.FileDescriptor;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

/** Private build only. No path or directory listing crosses the bridge. */
final class LinkDownloads {
    private static final int CHUNK = 256 * 1024;
    private static final int READ = OsConstants.O_RDONLY | OsConstants.O_NOFOLLOW | OsConstants.O_NONBLOCK;
    private final MainActivity activity;
    private final WebView web;
    private final Executor worker;
    private final BooleanSupplier visible;
    private final Map<String, Pending> pending = new HashMap<>();

    private static final class Pending {
        final String request;
        final long expires;
        String name;
        StructStat snapshot;
        int offset;
        Pending(String request, long expires) { this.request = request; this.expires = expires; }
    }

    LinkDownloads(MainActivity activity, WebView web, Executor worker, BooleanSupplier visible) {
        this.activity = activity;
        this.web = web;
        this.worker = worker;
        this.visible = visible;
    }

    static String access() {
        if (!BuildConfig.PRIVATE_PHONE_USE || Build.VERSION.SDK_INT < 30) return "unsupported";
        return Environment.isExternalStorageManager() ? "granted" : "denied";
    }

    void settings() {
        activity.runOnUiThread(() -> {
            if (!BuildConfig.PRIVATE_PHONE_USE || Build.VERSION.SDK_INT < 30 || !visible.getAsBoolean()) return;
            try {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:" + activity.getPackageName())));
            } catch (RuntimeException unavailable) {
                try { activity.startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)); }
                catch (RuntimeException missing) { Toast.makeText(activity, "请在系统设置中查找「所有文件访问权限」", Toast.LENGTH_LONG).show(); }
            }
        });
    }

    // O_NOFOLLOW on both components. Pin the parent across listing/open, even
    // if another app renames or swaps Download while the user is confirming.
    private static ParcelFileDescriptor root() throws Exception {
        File downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        FileDescriptor fd = Os.open(downloads.getAbsolutePath(), READ, 0);
        try {
            if (!OsConstants.S_ISDIR(Os.fstat(fd).st_mode)) throw new java.io.IOException();
            return ParcelFileDescriptor.dup(fd);
        } finally { Os.close(fd); }
    }

    private boolean paired(String request) throws Exception {
        JSONObject route = new JSONObject(request);
        JSONObject config = LinkBackgroundClient.readConfig(activity);
        String sender = route.getString("from");
        return config != null && route.getString("id").matches("[a-f0-9-]{36}") && sender.matches("[a-f0-9-]{36}")
            && !sender.equals(route.getString("to")) && route.getString("space").equals(config.optString("space"))
            && route.getString("to").equals(config.optString("device")) && !route.getString("key").isEmpty()
            && route.getString("key").equals(LinkBackgroundClient.peerKey(activity, config, sender));
    }

    void find(String ticket, String request, String exact) {
        if (ticket == null || !ticket.matches("[a-f0-9-]{36}") || request == null || request.length() > 2048
            || exact == null || exact.length() > 160 || !"granted".equals(access())) return;
        final Pending item;
        try { item = new Pending(request, new JSONObject(request).getLong("expires")); }
        catch (Exception invalid) { return; }
        synchronized (this) {
            pending.values().removeIf(value -> value.expires <= System.currentTimeMillis());
            if (pending.size() >= 32 || pending.putIfAbsent(ticket, item) != null) return;
        }
        web.post(() -> {
            if (!visible.getAsBoolean()) { drop(ticket); return; }
            worker.execute(() -> {
                JSONObject result = new JSONObject();
                try {
                    result.put("ticket", ticket);
                    if (active(ticket, item) && paired(request)) preview(item, exact, result);
                } catch (Exception ignored) { /* Manual selection remains available. */ }
                web.post(() -> {
                    if (!active(ticket, item) || !visible.getAsBoolean()) { drop(ticket); return; }
                    if (!result.has("name")) drop(ticket);
                    web.evaluateJavascript("window.dispatchEvent(new CustomEvent('yiyu-download',{detail:" + result + "}))", null);
                });
            });
        });
    }

    private void preview(Pending item, String exact, JSONObject result) throws Exception {
        try (ParcelFileDescriptor fd = root()) {
            File dir = new File("/proc/self/fd/" + fd.getFd());
            DownloadSelection.Item best = DownloadSelection.find(dir, exact);
            if (best == null) return;
            if (best.size() > DownloadSelection.LIMIT) { result.put("oversize", true); return; }
            StructStat stat = Os.lstat(new File(dir, best.name()).getPath());
            if (!OsConstants.S_ISREG(stat.st_mode) || stat.st_size != best.size() ||
                stat.st_mtime != best.modified() / 1000) return;
            synchronized (this) {
                item.snapshot = stat;
                item.name = best.name();
            }
            result.put("name", best.name()).put("size", best.size()).put("modified", best.modified());
        }
    }

    private synchronized boolean active(String ticket, Pending item) {
        return item != null && pending.get(ticket) == item && MainActivity.foreground
            && item.expires > System.currentTimeMillis() && "granted".equals(access());
    }

    private static boolean matches(StructStat a, StructStat b) {
        return Build.VERSION.SDK_INT >= 30 && OsConstants.S_ISREG(b.st_mode)
            && a.st_ino == b.st_ino && a.st_dev == b.st_dev && a.st_size == b.st_size
            && a.st_mtim.equals(b.st_mtim) && a.st_ctim.equals(b.st_ctim);
    }

    synchronized String read(String ticket, String request, int offset) {
        Pending item = pending.get(ticket);
        try {
            if (active(ticket, item) && item.snapshot != null && item.request.equals(request) && offset == item.offset
                && (offset != 0 || paired(request))) {
                byte[] bytes = readChunk(item);
                if (active(ticket, item)) {
                    item.offset += bytes.length;
                    if (item.offset == item.snapshot.st_size) {
                        drop(ticket);
                        if (!paired(request)) return "";
                    }
                    return Base64.encodeToString(bytes, Base64.NO_WRAP);
                }
            }
        } catch (Exception ignored) { /* Fail closed on replacement, permission changes or short reads. */ }
        drop(ticket);
        return "";
    }

    private static byte[] readChunk(Pending item) throws Exception {
        try (ParcelFileDescriptor dir = root()) {
            String path = "/proc/self/fd/" + dir.getFd() + "/" + item.name;
            if (java.nio.file.Files.exists(new File(path + ".aria2").toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
                throw new java.io.IOException();
            FileDescriptor fd = Os.open(path, READ, 0);
            try {
                if (!matches(item.snapshot, Os.fstat(fd))) throw new java.io.IOException();
                byte[] bytes = new byte[(int) Math.min(CHUNK, item.snapshot.st_size - item.offset)];
                int n = Os.pread(fd, bytes, 0, bytes.length, item.offset);
                if (n != bytes.length || !matches(item.snapshot, Os.fstat(fd)) || !matches(item.snapshot, Os.lstat(path)))
                    throw new java.io.IOException();
                return bytes;
            } finally { Os.close(fd); }
        }
    }

    synchronized void drop(String ticket) { pending.remove(ticket); }
    synchronized void clear() { pending.clear(); }
}
