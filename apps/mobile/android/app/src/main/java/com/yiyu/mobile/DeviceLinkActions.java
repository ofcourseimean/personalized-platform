package com.yiyu.mobile;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

final class DeviceLinkActions {
    private static final int PICK = 311, SAVE = 312, CHUNK = 256 * 1024;
    private static final long LIMIT = 64L * 1024 * 1024;
    private static final Map<String, String[]> APP_ALIASES = new LinkedHashMap<>();
    static {
        APP_ALIASES.put("tv.danmaku.bili", new String[]{"bilibili", "哔哩哔哩", "b站", "b 站"});
        APP_ALIASES.put("tv.danmaku.bilibilihd", new String[]{"bilibili hd", "哔哩哔哩hd", "b站hd", "bilibili", "哔哩哔哩", "b站"});
        APP_ALIASES.put("com.bilibili.app.in", new String[]{"bilibili国际版", "哔哩哔哩国际版", "bilibili", "哔哩哔哩", "b站"});
        APP_ALIASES.put("com.tencent.mm", new String[]{"微信", "wechat", "weixin", "wx"});
        APP_ALIASES.put("com.tencent.mobileqq", new String[]{"qq", "手机qq", "腾讯qq"});
        APP_ALIASES.put("com.android.chrome", new String[]{"chrome", "浏览器"});
        APP_ALIASES.put("com.android.settings", new String[]{"设置", "系统设置", "settings"});
    }

    private final MainActivity activity;
    private final WebView web;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ExecutorService runner = Executors.newCachedThreadPool();
    final LinkDownloads downloads;
    private ValueCallback<Uri[]> picker;
    private boolean pickingFolder;
    private Stage stage;
    private volatile boolean closed;

    private static final class Stage {
        final String id, name;
        final File file;
        long size;
        boolean selecting;
        Stage(String id, String name, File file) { this.id = id; this.name = name; this.file = file; }
    }

    DeviceLinkActions(MainActivity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        downloads = new LinkDownloads(activity, web, writer, () -> foreground() && localPage());
        File[] old = activity.getCacheDir().listFiles((folder, name) -> name.startsWith("yiyu-link-"));
        if (old != null) for (File file : old) if (file.lastModified() < System.currentTimeMillis() - 86_400_000) file.delete();
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!foreground() || picker != null || !localPage()) return false;
                picker = callback;
                try {
                    String[] types = params.getAcceptTypes();
                    pickingFolder = types.length == 1 && LinkDocumentPicker.LATEST.equals(types[0]);
                    boolean single = types.length == 1 && LinkDocumentPicker.SINGLE.equals(types[0]);
                    Intent intent = pickingFolder || single ? LinkDocumentPicker.intent(pickingFolder)
                        : params.createIntent().addCategory(Intent.CATEGORY_OPENABLE);
                    activity.startActivityForResult(intent, PICK);
                } catch (RuntimeException error) { picker = null; callback.onReceiveValue(null); }
                return true;
            }
        });
    }

    private boolean localPage() { return "https://appassets.androidplatform.net/assets/web/index.html".equals(web.getUrl()); }
    private boolean foreground() { return !closed && MainActivity.foreground && activity.hasWindowFocus() && !activity.isFinishing(); }

    private void emit(String id, String status, String note) {
        if (closed) return;
        String detail = "{\"id\":" + JSONObject.quote(id) + ",\"status\":" + JSONObject.quote(status) + ",\"note\":" + JSONObject.quote(note) + "}";
        web.post(() -> { if (!closed && localPage()) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('yiyu-device-link',{detail:" + detail + "}))", null); });
    }

    static PhoneTaskApps.App findApp(Context context, String rawTarget) {
        if (rawTarget == null || rawTarget.trim().isEmpty() || rawTarget.length() > 120) return null;
        String target = rawTarget.trim();
        String lower = target.toLowerCase(Locale.ROOT);
        List<PhoneTaskApps.App> all = PhoneTaskApps.available(context);
        List<PhoneTaskApps.App> exact = new ArrayList<>();
        for (PhoneTaskApps.App app : all) {
            if (app.label.equalsIgnoreCase(target) || app.owner().equalsIgnoreCase(target)) exact.add(app);
        }
        if (exact.size() == 1) return exact.get(0);

        for (Map.Entry<String, String[]> entry : APP_ALIASES.entrySet()) {
            for (String alias : entry.getValue()) {
                if (lower.equals(alias)) {
                    for (PhoneTaskApps.App app : all) if (app.owner().equals(entry.getKey())) return app;
                }
            }
        }
        List<PhoneTaskApps.App> partial = new ArrayList<>();
        for (PhoneTaskApps.App app : all) {
            if (app.label.toLowerCase(Locale.ROOT).contains(lower)) {
                partial.add(app);
            }
        }
        return partial.size() == 1 ? partial.get(0) : null;
    }

    static List<PhoneTaskApps.App> matchTaskApps(Context context, String goal) {
        String lower = goal.toLowerCase(Locale.ROOT);
        Map<PhoneTaskApps.App, Integer> matches = new LinkedHashMap<>();
        Set<String> ambiguousLabels = new HashSet<>();
        Set<String> labels = new HashSet<>();
        for (PhoneTaskApps.App app : PhoneTaskApps.available(context)) {
            String label = app.label.toLowerCase(Locale.ROOT);
            int found = label.length() >= 2 ? appMention(lower, label) : -1;
            if (found >= 0 && !labels.add(label)) ambiguousLabels.add(label);
            for (String alias : APP_ALIASES.getOrDefault(app.owner(), new String[0])) {
                int at = appMention(lower, alias);
                if (at >= 0 && (found < 0 || at < found)) found = at;
            }
            if (found >= 0) matches.put(app, found);
        }
        if (!ambiguousLabels.isEmpty()) return java.util.Collections.emptyList();
        List<PhoneTaskApps.App> result = new ArrayList<>(matches.keySet());
        result.sort(Comparator.comparingInt(matches::get));
        return result;
    }

    private static int appMention(String goal, String label) {
        if (!label.matches("[a-z0-9]+")) return goal.indexOf(label);
        java.util.regex.Matcher token = Pattern.compile("(?<![a-z0-9])" + Pattern.quote(label) + "(?![a-z0-9])").matcher(goal);
        return token.find() ? token.start() : -1;
    }

    static boolean openUrl(Context context, String target) {
        if (target == null || target.length() > 1600 || target.indexOf('\\') >= 0) return false;
        Uri uri = Uri.parse(target);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null || !host.contains(".") || uri.getUserInfo() != null) return false;
        for (String parameter : uri.getQueryParameterNames()) {
            if (parameter.toLowerCase(Locale.ROOT).matches(".*(token|secret|password|passwd|authorization|api_?key|session|cookie|signature|credential).*")) return false;
        }
        context.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        return true;
    }

    void run(String id, String action, String value, boolean confirmedBySender) {
        runner.execute(() -> PhoneRemoteTask.start(activity, id, action, value, confirmedBySender,
            (phase, note) -> emit(id, phase, note)));
    }

    boolean runRemote(String id, String from, long expires, String action, String goal, boolean confirmedBySender) {
        return LinkRemoteTasks.accept(activity, id, from, expires, action, goal, confirmedBySender,
            (phase, note) -> emit(id, phase, note));
    }

    String capabilities() { return BuildConfig.PRIVATE_PHONE_USE ? "assist" : ""; }

    String listLaunchableAppsJson() {
        JSONArray arr = new JSONArray();
        for (PhoneTaskApps.App app : PhoneTaskApps.available(activity)) {
            try { arr.put(new JSONObject().put("pkg", app.owner()).put("label", app.label)); } catch (Exception ignored) { }
        }
        return arr.toString();
    }

    private synchronized void dropStage(Stage current) {
        current.file.delete();
        if (current == stage) stage = null;
    }

    synchronized boolean stage(String id, String name, String encoded) {
        if (closed || id == null || !id.matches("[a-f0-9-]{36}") || name == null || name.trim().isEmpty() || name.length() > 160
            || !name.equals(new File(name).getName()) || name.contains("\\") || name.equals(".") || name.equals("..")
            || encoded == null || encoded.length() > 350_000) return false;
        try {
            if (stage == null) stage = new Stage(id, name, File.createTempFile("yiyu-link-" + UUID.randomUUID(), ".bin", activity.getCacheDir()));
            if (!stage.id.equals(id) || !stage.name.equals(name) || stage.selecting) return false;
            byte[] part = Base64.decode(encoded, Base64.NO_WRAP);
            if (part.length > CHUNK || stage.size + part.length > LIMIT) return false;
            try (FileOutputStream output = new FileOutputStream(stage.file, true)) { output.write(part); }
            stage.size += part.length;
            return true;
        } catch (Exception error) { if (stage != null) dropStage(stage); return false; }
    }

    synchronized void discard(String id) { if (stage != null && stage.id.equals(id) && !stage.selecting) dropStage(stage); }

    String autoSave(String id, String name, String mime) {
        final Stage current;
        synchronized (this) {
            if (stage == null || !stage.id.equals(id) || stage.selecting) {
                return "{\"ok\":false,\"error\":\"没有待落盘的临时文件。\"}";
            }
            current = stage;
            stage = null;
        }
        try (FileInputStream input = new FileInputStream(current.file)) {
            JSONObject saved = saveStreamToDownloads(activity, name != null && !name.isEmpty() ? name : current.name, mime, input);
            return saved.toString();
        } catch (Exception error) {
            return "{\"ok\":false,\"error\":\"自动保存到 Download/一隅 失败。\"}";
        } finally {
            current.file.delete();
        }
    }

    String commitReceived(String id, String route, String payload) {
        if (route == null || payload == null || route.length() > 512 || payload.length() > 1024) return "";
        final Stage current;
        synchronized (this) {
            if (stage == null || !stage.id.equals(id) || stage.selecting || closed) return "";
            current = stage; stage = null;
        }
        try (FileInputStream input = new FileInputStream(current.file)) {
            LinkFileOffer offer = LinkFileOffer.parse(new JSONObject(route), new JSONObject(payload));
            JSONObject config = LinkBackgroundClient.readConfig(activity);
            if (config == null || !offer.name().equals(current.name) || offer.size() != current.size) return "";
            return LinkReceivedFiles.save(activity, config, offer, input);
        } catch (Exception unavailable) { return ""; }
        finally { current.file.delete(); }
    }

    static JSONObject saveBytesToDownloads(Context context, String name, String mime, byte[] data) throws Exception {
        try (ByteArrayInputStream input = new ByteArrayInputStream(data)) {
            return saveStreamToDownloads(context, name, mime, input);
        }
    }

    private static JSONObject saveStreamToDownloads(Context context, String rawName, String rawMime, InputStream input) throws Exception {
        String name = new File(rawName).getName();
        String mime = (rawMime == null || rawMime.trim().isEmpty()) ? guessMime(name) : rawMime;
        if (Build.VERSION.SDK_INT >= 29) {
            ContentResolver resolver = context.getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/一隅");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new java.io.IOException("MediaStore insert failed");
            try (OutputStream out = resolver.openOutputStream(uri, "w")) {
                if (out == null) throw new java.io.IOException("openOutputStream null");
                copyStream(input, out);
            } catch (Exception error) {
                resolver.delete(uri, null, null);
                throw error;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            String label = "Download/一隅/" + name;
            return new JSONObject().put("ok", true).put("uri", uri.toString()).put("label", label);
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "一隅");
        if (!dir.exists() && !dir.mkdirs()) dir = new File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "一隅");
        dir.mkdirs();
        File target = uniqueLegacyFile(dir, name);
        try (FileOutputStream out = new FileOutputStream(target)) { copyStream(input, out); }
        return new JSONObject().put("ok", true).put("uri", Uri.fromFile(target).toString()).put("label", "Download/一隅/" + target.getName());
    }

    private static File uniqueLegacyFile(File dir, String name) {
        File candidate = new File(dir, name);
        if (!candidate.exists()) return candidate;
        int dot = name.lastIndexOf('.');
        String stem = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            File next = new File(dir, stem + "(" + i + ")" + ext);
            if (!next.exists()) return next;
        }
        return new File(dir, UUID.randomUUID() + ext);
    }

    private static void copyStream(InputStream in, OutputStream out) throws java.io.IOException {
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        out.flush();
    }

    private static String guessMime(String name) {
        int dot = name.lastIndexOf('.');
        if (dot > 0) {
            String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
            String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
            if (guessed != null && !guessed.isEmpty()) return guessed;
        }
        return "application/octet-stream";
    }

    boolean openSaved(String target) {
        if (target == null || target.trim().isEmpty()) return false;
        try {
            Uri uri = Uri.parse(target);
            if (!"content".equals(uri.getScheme())) return false;
            String mime = activity.getContentResolver().getType(uri);
            Intent view = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, mime == null || mime.isEmpty() ? "*/*" : mime)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            activity.startActivity(Intent.createChooser(view, "打开已保存文件"));
            return true;
        } catch (RuntimeException error) {
            return false;
        }
    }

    void save(String id) {
        activity.runOnUiThread(() -> {
            synchronized (this) {
                if (stage == null || !stage.id.equals(id) || stage.selecting || !foreground() || !localPage()) {
                    emit(id, "failed", "请在一隅前台选择保存位置。");
                    return;
                }
                stage.selecting = true;
                try {
                    Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/octet-stream").putExtra(Intent.EXTRA_TITLE, stage.name);
                    activity.startActivityForResult(save, SAVE);
                } catch (RuntimeException error) { dropStage(stage); emit(id, "failed", "系统文件选择器不可用。"); }
            }
        });
    }

    boolean result(int request, int result, Intent data) {
        if (request == PICK) {
            if (picker != null) {
                ValueCallback<Uri[]> callback = picker;
                if (pickingFolder && result == Activity.RESULT_OK && data != null) {
                    writer.execute(() -> {
                        Uri selected = null;
                        try { selected = LinkDocumentPicker.latest(activity.getContentResolver(), data.getData()); }
                        catch (RuntimeException ignored) { /* Permission expired or provider disappeared. */ }
                        final Uri item = selected;
                        web.post(() -> {
                            if (callback != picker) return;
                            picker = null;
                            if (item == null) android.widget.Toast.makeText(activity, "无法确定唯一的最新文件，请手动选择文件", android.widget.Toast.LENGTH_LONG).show();
                            callback.onReceiveValue(item != null && localPage() && !closed ? new Uri[]{item} : null);
                        });
                    });
                } else {
                    picker = null;
                    callback.onReceiveValue(localPage() ? WebChromeClient.FileChooserParams.parseResult(result, data) : null);
                }
            }
            return true;
        }
        if (request != SAVE) return false;
        final Stage current;
        synchronized (this) { current = stage; }
        if (current == null) return true;
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            dropStage(current); emit(current.id, "failed", "未选择保存位置。"); return true;
        }
        Uri uri = data.getData();
        writer.execute(() -> {
            try (FileInputStream input = new FileInputStream(current.file); OutputStream output = activity.getContentResolver().openOutputStream(uri, "w")) {
                if (output == null) throw new java.io.IOException();
                copyStream(input, output);
            } catch (Exception error) {
                emit(current.id, "failed", "系统未能完整保存文件，请重试。");
                return;
            } finally { dropStage(current); }
            emit(current.id, "completed", "文件已保存。");
        });
        return true;
    }

    synchronized void close() {
        closed = true;
        downloads.clear();
        if (picker != null) { picker.onReceiveValue(null); picker = null; }
        if (stage != null && !stage.selecting) dropStage(stage);
        writer.shutdown();
        runner.shutdown();
    }
}
