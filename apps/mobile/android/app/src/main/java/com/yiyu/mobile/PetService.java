package com.yiyu.mobile;

import android.animation.ValueAnimator;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Toast;

public class PetService extends Service {
    private WindowManager windows;
    private PetView pet;
    private static volatile PetService current;
    static boolean visibleForSensing() { PetService service = current; return service != null && service.shown && service.pet != null && service.pet.isAttachedToWindow(); }
    static void desktopChanged(boolean home, PetSurfaceGeometry.Surface[] surfaces) {
        PetService service = current;
        if (service != null && service.pet != null) service.pet.post(() -> service.updateContacts(home, surfaces));
    }
    private final PetContacts contacts = new PetContacts();
    static void visibilityChanged() { PetService service = current; if (service != null && service.pet != null) service.pet.post(service::refreshVisibility); }
    private final VoiceEvents.Listener voice = event -> activityChanged();
    private final PhoneTaskStatus.Listener phoneStatus = event -> activityChanged();
    private WindowManager.LayoutParams position;
    private PetGeometry.Area area;
    private SharedPreferences preferences;
    private String pose = "right-edge";
    private boolean resting, shown = true, dragging, observing;
    private boolean desktopHome, touching;
    private int wanderStep;
    private int dragX, dragY;
    private String dragPose;
    private ValueAnimator docking;
    private ValueAnimator wandering;
    private PetGeometry.Placement anchor;
    private final Runnable wander = this::wander;
    private AlertDialog menu;
    private final SharedPreferences.OnSharedPreferenceChangeListener changed = (prefs, key) -> {
        if (pet != null && ("style".equals(key) || "scale".equals(key) || "motion".equals(key))) { closeChat(); layout(); }
        if ("wander".equals(key)) activityChanged();
    };
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) { refreshVisibility(); }
    };
    int dp(float value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    @Override public int onStartCommand(Intent intent, int flags, int id) {
        if (intent != null && "stop".equals(intent.getAction())) { stopSelf(); return START_NOT_STICKY; }
        if (!Settings.canDrawOverlays(this)) { stopSelf(); return START_NOT_STICKY; }
        if (pet != null) return START_NOT_STICKY;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel("yiyu-pet", "桌面伙伴", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, PetService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, "yiyu-pet").setContentTitle("小鱼陪着你").setContentText("轻点开始/结束语音，拖动放置，长按调整；锁屏时休息")
            .setSmallIcon(android.R.drawable.ic_menu_info_details).setContentIntent(open).addAction(new Notification.Action.Builder(null, "收起小鱼", stop).build()).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(18, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(18, notification);
        current = this; VoiceEvents.add(voice); PhoneTaskStatus.add(phoneStatus);
        windows = getSystemService(WindowManager.class); preferences = PetPreferences.get(this);
        pose = preferences.getString("pose", "right-edge"); resting = preferences.getBoolean("resting", false);
        position = new WindowManager.LayoutParams(dp(108), dp(135), WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT);
        position.gravity = Gravity.TOP | Gravity.LEFT;
        pet = new PetView(this, this::toggleChat, this::openMenu, this::drag, this::touch);
        layout();
        try { windows.addView(pet, position); }
        catch (RuntimeException error) { Toast.makeText(this, "无法显示小鱼，请检查悬浮权限", Toast.LENGTH_LONG).show(); stopSelf(); return START_NOT_STICKY; }
        preferences.registerOnSharedPreferenceChangeListener(changed);
        IntentFilter filter = new IntentFilter(); filter.addAction(Intent.ACTION_SCREEN_OFF); filter.addAction(Intent.ACTION_SCREEN_ON); filter.addAction(Intent.ACTION_USER_PRESENT);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screen, filter, Context.RECEIVER_NOT_EXPORTED); else registerReceiver(screen, filter);
        observing = true; refreshVisibility();
        return START_NOT_STICKY;
    }
    private PetGeometry.Area safeArea() {
        if (Build.VERSION.SDK_INT >= 30) {
            android.view.WindowMetrics metrics = windows.getCurrentWindowMetrics(); Rect bounds = metrics.getBounds();
            android.graphics.Insets insets = metrics.getWindowInsets().getInsetsIgnoringVisibility(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            return new PetGeometry.Area(insets.left, insets.top, bounds.width() - insets.right, bounds.height() - insets.bottom);
        }
        android.util.DisplayMetrics metrics = new android.util.DisplayMetrics(); windows.getDefaultDisplay().getRealMetrics(metrics);
        WindowInsets legacy = pet == null ? null : pet.getRootWindowInsets();
        if (legacy != null) return new PetGeometry.Area(legacy.getStableInsetLeft(), legacy.getStableInsetTop(), metrics.widthPixels - legacy.getStableInsetRight(), metrics.heightPixels - legacy.getStableInsetBottom());
        return new PetGeometry.Area(dp(8), dp(28), metrics.widthPixels - dp(8), metrics.heightPixels - dp(48));
    }
    private void layout() {
        stopWandering();
        if (docking != null) docking.cancel();
        if (dragging) {
            pet.action("land");
            pet.contact(false);
        }
        if (contacts.attached()) pose = "float";
        contacts.clearAttachment();
        area = safeArea();
        String mode = preferences.getString("style", "figurine");
        float density = getResources().getDisplayMetrics().density;
        int base = PetGeometry.defaultWidthDp(mode, Math.round(area.width() / density), Math.round(area.height() / density));
        float aspect = "mark".equals(mode) ? 4f / 3f : 1.75f;
        int maxWidth = Math.max(dp(44), Math.round(area.height() * .36f / aspect));
        position.width = Math.max(1, Math.min(dp(base * preferences.getFloat("scale", 1)), Math.min(area.width(), maxWidth)));
        position.height = Math.max(1, Math.min(area.height(), Math.round(position.width * aspect)));
        PetGeometry.Placement restored = PetGeometry.restore(area, position.width, position.height, preferences.getFloat("nx", 1), preferences.getFloat("ny", .4f), pose);
        position.x = restored.x; position.y = restored.y; dragging = false; rememberAnchor(); updateWindow(); activityChanged(); DesktopSenseService.refresh();
    }
    private void render() {
        if (pet == null) return;
        PhoneTaskService task = PhoneTaskService.get();
        String taskPhase = task != null && task.active() ? PhoneTaskStatus.snapshot().optString("phase", "") : "";
        pet.render(preferences.getString("style", "figurine"), pose, preferences.getBoolean("motion", true) && ValueAnimator.areAnimatorsEnabled(), resting, shown, taskPhase);
    }
    private void activityChanged() {
        if (pet == null) return;
        render();
        if (canWander()) scheduleWandering(); else stopWandering();
    }
    private boolean canWander() {
        PhoneTaskService task = PhoneTaskService.get();
        return pet != null && pet.isAttachedToWindow() && anchor != null && PetAmbientMotion.allowed(
            MainActivity.foreground || desktopHome, shown && !resting && !touching && !dragging && (menu == null || !menu.isShowing()),
            !VoiceService.running() && (task == null || !task.active()),
            preferences.getBoolean("motion", true) && ValueAnimator.areAnimatorsEnabled(), preferences.getBoolean("wander", false),
            contacts.attached() || docking != null && docking.isRunning(), pose, preferences.getString("style", "figurine"));
    }
    private void touch(boolean touching) { this.touching = touching; activityChanged(); }
    private void rememberAnchor() {
        anchor = new PetGeometry.Placement(position.x, position.y, pose);
        wanderStep = 0;
    }
    private void scheduleWandering() {
        pet.removeCallbacks(wander);
        if (wandering == null && canWander()) pet.postDelayed(wander, 18_000);
    }
    private void stopWandering() {
        if (pet != null) pet.removeCallbacks(wander);
        if (wandering != null) {
            ValueAnimator current = wandering;
            wandering = null;
            current.removeAllListeners();
            current.cancel();
            if (pet != null) pet.action("land");
        }
    }
    private void wander() {
        if (!canWander()) return;
        PetGeometry.Placement target = PetAmbientMotion.destination(area, position.width, position.height, anchor, wanderStep++, dp(32));
        int fromX = position.x, fromY = position.y;
        if (target.x == fromX && target.y == fromY) { scheduleWandering(); return; }
        wandering = ValueAnimator.ofFloat(0, 1);
        wandering.setDuration(900);
        wandering.setInterpolator(new android.view.animation.AccelerateDecelerateInterpolator());
        wandering.addUpdateListener(animation -> {
            if (!canWander()) { stopWandering(); return; }
            float fraction = (float) animation.getAnimatedValue();
            position.x = fromX + Math.round((target.x - fromX) * fraction);
            position.y = fromY + Math.round((target.y - fromY) * fraction);
            updateWindow();
        });
        wandering.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator animation) { wandering = null; scheduleWandering(); }
        });
        pet.action("walk");
        wandering.start();
    }
    private void updateWindow() { if (pet != null && pet.isAttachedToWindow()) { try { windows.updateViewLayout(pet, position); } catch (IllegalArgumentException ignored) { } } }
    private void persistPosition() { PetPreferences.position(this, area, position.width, position.height, position.x, position.y, contacts.attached() ? "float" : pose); }
    private void updateContacts(boolean home, PetSurfaceGeometry.Surface[] surfaces) {
        if (pet == null || area == null) return;
        home = home && shown && DesktopSense.active(this);
        if (desktopHome != home) {
            desktopHome = home;
            activityChanged();
        }
        PetGeometry.Placement next = contacts.update(home, surfaces, area, position.width, position.height, position.x, position.y, dp(36));
        if (!home) pet.contact(false);
        if (dragging) return;
        if (next != null) {
            if (docking != null) docking.cancel();
            position.x = next.x; position.y = next.y; pose = next.pose;
            rememberAnchor(); updateWindow(); activityChanged(); // No widget bounds or attachment saved to preferences.
        }
        pet.contact(false);
    }
    private void drag(int dx, int dy, boolean finish, boolean cancelled) {
        if (!dragging) {
            if (docking != null) docking.cancel();
            dragPose = contacts.attached() ? "float" : pose;
            contacts.clearAttachment(); dragX = position.x; dragY = position.y; dragging = true; closeChat();
            pet.action("lift"); DesktopSenseService.refresh();
        }
        boolean perched = "perch".equals(pose);
        PetGeometry.Placement next = PetGeometry.place(area, position.width, position.height, dragX + dx, dragY + dy, finish && !perched, dp(30));
        boolean sense = DesktopSense.requested(this) && (!finish || DesktopSense.active(this));
        PetSurfaceGeometry.Surface surface = !cancelled && sense && !"mark".equals(preferences.getString("style", "figurine")) ? contacts.nearby(area, position.width, position.height, next.x, next.y, dp(32)) : null;
        pet.contact(surface != null);
        if (!finish) { position.x = next.x; position.y = next.y; updateWindow(); return; }
        pet.contact(false);
        if (surface != null) next = new PetGeometry.Placement(next.x, contacts.attach(surface, position.height), "perch");
        dragging = false; pose = surface != null || perched ? "perch" : next.pose; render();
        if (cancelled) { next = PetGeometry.place(area, position.width, position.height, dragX, dragY, false, 0); pose = dragPose; render(); }
        final PetGeometry.Placement target = next;
        pet.action("perch".equals(pose) ? "sit" : pose.endsWith("edge") ? "edge" : "land");
        final int fromX = position.x, fromY = position.y;
        if (!preferences.getBoolean("motion", true) || !ValueAnimator.areAnimatorsEnabled()) {
            position.x = next.x; position.y = next.y; rememberAnchor(); updateWindow(); persistPosition(); activityChanged(); return;
        }
        docking = ValueAnimator.ofFloat(0, 1); docking.setDuration(230); docking.setInterpolator(new android.view.animation.DecelerateInterpolator());
        docking.addUpdateListener(animation -> { float progress = (float) animation.getAnimatedValue(); position.x = fromX + Math.round((target.x - fromX) * progress); position.y = fromY + Math.round((target.y - fromY) * progress); updateWindow(); });
        docking.addListener(new android.animation.AnimatorListenerAdapter() {
            @Override public void onAnimationEnd(android.animation.Animator animation) { docking = null; rememberAnchor(); persistPosition(); activityChanged(); }
        }); docking.start();
    }
    private void setPose(String next) {
        stopWandering();
        if (docking != null) docking.cancel();
        contacts.clearAttachment();
        pose = next;
        if ("left-edge".equals(next)) position.x = area.left;
        if ("right-edge".equals(next)) position.x = area.right - position.width;
        if ("bottom-edge".equals(next)) position.y = area.bottom - position.height;
        rememberAnchor(); persistPosition(); updateWindow(); activityChanged(); pet.action("perch".equals(next) ? "sit" : "stand");
    }
    private void refreshVisibility() {
        shown = getSystemService(PowerManager.class).isInteractive() && !getSystemService(KeyguardManager.class).isKeyguardLocked();
        if (!shown) { closeChat(); if (menu != null) menu.dismiss(); DesktopSense.clear(); }
        if (pet != null) { pet.setVisibility(shown ? View.VISIBLE : View.GONE); activityChanged(); }
        if (shown) DesktopSenseService.refresh();
    }
    private void openMenu() {
        if (!shown || pet == null) return;
        stopWandering();
        PhoneTaskService phone = PhoneTaskService.get();
        String[] actions = { VoiceService.running() ? "结束语音" : "和小鱼说话", "打个招呼", "自由放置", "靠左边", "靠右边", "放在底部", "坐在这里", resting ? "醒一醒" : "歇一会儿", "打开一隅", "收起小鱼", phone != null && phone.active() ? "结束手机代办" : "手机代办", preferences.getBoolean("wander", false) ? "关闭轻轻走动" : "允许轻轻走动", "摸摸头", "伸个懒腰" };
        menu = new AlertDialog.Builder(new android.view.ContextThemeWrapper(this, android.R.style.Theme_Material_Light_Dialog_Alert)).setTitle("小鱼 · 留在你喜欢的位置").setItems(actions, (dialog, which) -> {
            if (which == 0) toggleChat();
            else if (which == 1 || which == 12 || which == 13) {
                resting = false; preferences.edit().putBoolean("resting", false).apply();
                activityChanged();
                if ("mark".equals(preferences.getString("style", "figurine"))) Toast.makeText(this, "切换到全身形态后可以互动", Toast.LENGTH_SHORT).show();
                else if (!preferences.getBoolean("motion", true) || !ValueAnimator.areAnimatorsEnabled()) Toast.makeText(this, "动作已关闭", Toast.LENGTH_SHORT).show();
                else if (which == 1) pet.greet();
                else pet.action(which == 12 ? "pet" : "stretch");
            }
            else if (which <= 6) setPose(new String[]{"", "", "float", "left-edge", "right-edge", "bottom-edge", "perch"}[which]);
            else if (which == 7) { resting = !resting; if (resting) stopService(new Intent(this, VoiceService.class)); preferences.edit().putBoolean("resting", resting).apply(); activityChanged(); }
            else if (which == 8) startActivity(new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            else if (which == 9) stopSelf();
            else if (which == 10 && phone != null && phone.active()) phone.stop("手机代办已停止。", true);
            else if (which == 10) startActivity(PhoneTaskActivity.intent(this, "").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            else preferences.edit().putBoolean("wander", !preferences.getBoolean("wander", false)).apply();
        }).create();
        menu.setOnDismissListener(dialog -> { menu = null; activityChanged(); });
        if (menu.getWindow() != null) menu.getWindow().setType(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY);
        try { menu.show(); } catch (RuntimeException ignored) { menu = null; }
    }
    private void toggleChat() {
        if (!shown) return;
        if (VoiceService.running()) { stopService(new Intent(this, VoiceService.class)); return; }
        resting = false; preferences.edit().putBoolean("resting", false).apply();
        startActivity(MainActivity.voiceIntent(this).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP));
    }
    private void closeChat() { /* Voice-first: no overlay text panel or second repository writer. */ }
    @Override public void onConfigurationChanged(Configuration config) { super.onConfigurationChanged(config); closeChat(); if (menu != null) menu.dismiss(); if (pet != null) layout(); }
    @Override public void onDestroy() {
        if (current == this) current = null;
        shown = false;
        DesktopSense.clear();
        VoiceEvents.remove(voice); PhoneTaskStatus.remove(phoneStatus); stopService(new Intent(this, VoiceService.class));
        stopWandering();
        if (observing) unregisterReceiver(screen);
        if (preferences != null) preferences.unregisterOnSharedPreferenceChangeListener(changed);
        if (docking != null) docking.cancel(); if (menu != null) menu.dismiss(); closeChat();
        if (pet != null) { pet.dispose(); try { windows.removeView(pet); } catch (IllegalArgumentException ignored) { } pet = null; }
        stopForeground(STOP_FOREGROUND_REMOVE); super.onDestroy();
    }
    @Override public IBinder onBind(Intent intent) { return null; }
}
