package com.yiyu.mobile;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import org.json.JSONObject;

final class DeviceLinkActions {
    private static final int PICK = 311, SAVE = 312, CHUNK = 256 * 1024;
    private static final long LIMIT = 64L * 1024 * 1024;
    private final MainActivity activity;
    private final WebView web;
    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private ValueCallback<Uri[]> picker;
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
        File[] old = activity.getCacheDir().listFiles((folder, name) -> name.startsWith("yiyu-link-"));
        if (old != null) for (File file : old) if (file.lastModified() < System.currentTimeMillis() - 86_400_000) file.delete();
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!foreground() || picker != null || !localPage()) return false;
                picker = callback;
                try {
                    activity.startActivityForResult(params.createIntent().addCategory(Intent.CATEGORY_OPENABLE), PICK);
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

    private boolean openApp(String target) {
        if (target == null || target.trim().isEmpty() || target.length() > 120) return false;
        PhoneTaskApps.App chosen = null;
        for (PhoneTaskApps.App app : PhoneTaskApps.available(activity)) {
            if (!app.label.equalsIgnoreCase(target.trim())) continue;
            if (chosen != null) return false;
            chosen = app;
        }
        return chosen != null && PhoneTaskApps.open(activity, chosen);
    }

    private boolean openUrl(String target) {
        if (target == null || target.length() > 1600 || target.indexOf('\\') >= 0) return false;
        Uri uri = Uri.parse(target);
        String host = uri.getHost();
        if (!"https".equals(uri.getScheme()) || host == null || !host.contains(".") || uri.getUserInfo() != null) return false;
        for (String parameter : uri.getQueryParameterNames()) {
            if (parameter.toLowerCase(java.util.Locale.ROOT).matches(".*(token|secret|password|passwd|authorization|api_?key|session|cookie|signature|credential).*")) return false;
        }
        activity.startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
        return true;
    }

    void run(String id, String action, String value) {
        activity.runOnUiThread(() -> {
            if (!foreground() || !localPage() || activity.getSystemService(android.app.KeyguardManager.class).isDeviceLocked()) {
                emit(id, "failed", "请在解锁后的目标设备上一隅内确认。");
                return;
            }
            try {
                if ("assist".equals(action) && BuildConfig.PRIVATE_PHONE_USE) {
                    activity.startActivity(PhoneTaskActivity.intent(activity, value));
                    emit(id, "waiting", "已打开手机代办，请在本机选择应用并开始。");
                } else {
                    boolean done = "open_app".equals(action) ? openApp(value) : "open_url".equals(action) && openUrl(value);
                    emit(id, done ? "submitted" : "failed", done ? "Android 已接收打开请求。" : "找不到唯一的应用，或此设备无法打开目标。");
                }
            } catch (RuntimeException error) { emit(id, "failed", "Android 无法打开请求的目标。"); }
        });
    }

    String capabilities() { return BuildConfig.PRIVATE_PHONE_USE ? "assist" : ""; }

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
                ValueCallback<Uri[]> callback = picker; picker = null;
                callback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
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
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                output.flush();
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
        if (picker != null) { picker.onReceiveValue(null); picker = null; }
        if (stage != null && !stage.selecting) dropStage(stage);
        writer.shutdown();
    }
}
