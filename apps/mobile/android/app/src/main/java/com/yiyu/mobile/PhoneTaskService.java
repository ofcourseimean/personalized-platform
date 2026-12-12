package com.yiyu.mobile;

import android.accessibilityservice.AccessibilityService;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Bitmap;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.PowerManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.util.function.Consumer;
import java.util.function.BiConsumer;

public final class PhoneTaskService extends AccessibilityService {
    private static volatile PhoneTaskService current;
    static PhoneTaskService get() { return BuildConfig.PRIVATE_PHONE_USE ? current : null; }
    private PhoneTaskController task;
    private String remoteTask;
    private boolean listening;
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { stop("锁屏后，手机代办已停止。", true); }
    };

    @Override protected void onServiceConnected() {
        if (!BuildConfig.PRIVATE_PHONE_USE) { disableSelf(); return; }
        current = this;
        if (!listening) {
            IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(screen, filter);
            listening = true;
        }
        observeEvents(false);
    }

    boolean start(Context initiator, String goal, java.util.List<PhoneTaskApps.App> apps, boolean preview) {
        return start(initiator, goal, apps, preview, null, null);
    }

    boolean start(Context initiator, String goal, java.util.List<PhoneTaskApps.App> apps, boolean preview,
                  String key, BiConsumer<String, String> outcome) {
        if (get() != this || !unlocked() || active()) return false;
        stop("已结束上一个代办。", true);
        remoteTask = key;
        task = new PhoneTaskController(this, goal, apps, preview, key, outcome);
        if (!task.start(initiator)) { task = null; remoteTask = null; return false; }
        observeEvents(true);
        return true;
    }

    boolean active() { return task != null && task.active(); }
    void clear(PhoneTaskController finished) { if (task == finished) { task = null; remoteTask = null; observeEvents(false); } }
    void stop(String reason, boolean hide) { if (task != null) task.stop(reason, hide); }
    void cancelRemote(String key) {
        if (key.equals(remoteTask)) stop("发起设备已停止手机代办。", true);
    }
    private void observeEvents(boolean enabled) {
        android.accessibilityservice.AccessibilityServiceInfo config = getServiceInfo();
        if (config == null) return;
        config.eventTypes = enabled ? AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED | AccessibilityEvent.TYPE_WINDOWS_CHANGED | AccessibilityEvent.TYPE_VIEW_SCROLLED : 0;
        setServiceInfo(config);
    }
    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        PhoneTaskController active = task;
        if (active != null && active.active()) {
            if (event.getEventType() == AccessibilityEvent.TYPE_VIEW_SCROLLED) active.scrolled(event);
            else active.windowChanged();
        }
    }
    boolean unlocked() {
        return getSystemService(PowerManager.class).isInteractive() && !getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    AccessibilityNodeInfo currentApplication(String expected) {
        if (get() != this || !unlocked()) return null;
        try { return findCurrentApplication(expected); }
        catch (IllegalStateException | SecurityException unavailable) { return null; }
    }

    private AccessibilityNodeInfo findCurrentApplication(String expected) {
        java.util.List<AccessibilityWindowInfo> windows = getWindows();
        AccessibilityNodeInfo node = getRootInActiveWindow();
        if (node == null) return null;
        String owner = PhoneTaskSnapshot.value(node.getPackageName());
        boolean ourOverlay = false;
        for (AccessibilityWindowInfo window : windows) {
            if (window.getId() != node.getWindowId()) continue;
            if (window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION && window.isActive() && expected.equals(owner)) return node;
            ourOverlay = window.getType() == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY && getPackageName().equals(owner);
            break;
        }
        node.recycle();
        if (!ourOverlay) return null;
        for (AccessibilityWindowInfo window : windows) {
            if (!window.isFocused() || window.getType() != AccessibilityWindowInfo.TYPE_APPLICATION) continue;
            AccessibilityNodeInfo behind = window.getRoot();
            if (behind != null && expected.equals(PhoneTaskSnapshot.value(behind.getPackageName()))) return behind;
            if (behind != null) behind.recycle();
        }
        return null;
    }

    boolean canPreview() { return Build.VERSION.SDK_INT >= 34; }
    private boolean canPreviewWindow(String expected, int windowId) {
        AccessibilityNodeInfo node = currentApplication(expected);
        if (node == null) return false;
        try { return node.getWindowId() == windowId && !PhoneTaskSnapshot.read(0, node).sensitive; }
        catch (IllegalStateException | SecurityException unavailable) { return false; }
        finally { node.recycle(); }
    }

    void preview(String expected, int windowId, Consumer<Bitmap> done) {
        if (!canPreview() || !canPreviewWindow(expected, windowId)) { done.accept(null); return; }
        try {
            takeScreenshotOfWindow(windowId, getMainExecutor(), new TakeScreenshotCallback() {
                @Override public void onSuccess(ScreenshotResult result) {
                    Bitmap copy = null;
                    try (HardwareBuffer pixels = result.getHardwareBuffer()) {
                        if (!canPreviewWindow(expected, windowId)) { done.accept(null); return; }
                        Bitmap wrapped = Bitmap.wrapHardwareBuffer(pixels, result.getColorSpace());
                        if (wrapped != null) {
                            int width = Math.min(620, wrapped.getWidth());
                            Bitmap scaled = wrapped;
                            try {
                                scaled = Bitmap.createScaledBitmap(wrapped, width, Math.max(1, width * wrapped.getHeight() / wrapped.getWidth()), true);
                                copy = scaled.copy(Bitmap.Config.ARGB_8888, false);
                            } finally { if (scaled != wrapped) scaled.recycle(); wrapped.recycle(); }
                        }
                    } catch (RuntimeException ignored) { }
                    done.accept(copy);
                }
                @Override public void onFailure(int code) { done.accept(null); }
            });
        } catch (RuntimeException error) { done.accept(null); }
    }

    @Override public void onInterrupt() { stop("手机代办已被系统暂停。", true); }
    @Override public boolean onUnbind(Intent intent) { close(); return super.onUnbind(intent); }
    private void close() {
        stop("手机代办权限已关闭。", true);
        if (listening) { unregisterReceiver(screen); listening = false; }
        if (current == this) current = null;
    }
    @Override public void onDestroy() { close(); super.onDestroy(); }
}
