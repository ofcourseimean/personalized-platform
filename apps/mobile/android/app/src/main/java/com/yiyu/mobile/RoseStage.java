package com.yiyu.mobile;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.hardware.*;
import android.os.*;
import android.view.*;
import android.webkit.WebView;
import org.json.JSONObject;

/** Only the full-screen WebView can own these transient resources. All mutations on the UI thread. */
final class RoseStage implements SensorEventListener {
    static final String VISIT = "com.yiyu.mobile.VISIT";
    private static java.lang.ref.WeakReference<RoseStage> current = new java.lang.ref.WeakReference<>(null);
    static boolean visible() { return current.get()!=null; }
    static void mouth(String session,float value) {
        RoseStage owner=current.get();
        if (owner==null) return;
        try { owner.emit("yiyu-stage",new JSONObject().put("kind","mouth").put("session",session).put("value",value)); }
        catch (org.json.JSONException ignored) { }
    }
    private final MainActivity host;
    private final WebView web;
    private final SensorManager sensors;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final FaceLook face;
    final LocalGreeting greeting;
    private boolean opened, resumed, motion, pinned, cameraPending, registered, immersive;
    private long last, shook;
    private float baseX, baseY;
    private final BroadcastReceiver screen = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                if (opened) {
                    set(false, false, false);
                    emit("yiyu-stage-lock", new JSONObject());
                }
                greeting.stop("");
            } else if (Intent.ACTION_POWER_DISCONNECTED.equals(intent.getAction())) {
                unpin("已断开电源，恢复自动息屏。");
            }
        }
    };
    RoseStage(MainActivity host, WebView web) {
        this.host = host;
        this.web = web;
        sensors = host.getSystemService(SensorManager.class);
        face = new FaceLook(host, this);
        greeting = new LocalGreeting(host, this);
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_POWER_DISCONNECTED);
        if (Build.VERSION.SDK_INT >= 33) host.registerReceiver(screen,filter,Context.RECEIVER_NOT_EXPORTED);
        else host.registerReceiver(screen,filter);
    }
    void emit(String name, JSONObject data) {
        if (!host.isDestroyed()) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('" + name + "',{detail:" + data + "}))",null);
    }
    boolean available() {
        return resumed && !host.isFinishing() && !host.isDestroyed() && !host.getSystemService(KeyguardManager.class).isKeyguardLocked();
    }
    void visit(Intent intent) {
        if (!VISIT.equals(intent.getAction())) return;
        intent.setAction(null);
        // Widget and notification only reveal artwork. Never grant a microphone or camera session.
        if (!host.getSystemService(KeyguardManager.class).isKeyguardLocked()) emit("yiyu-visit",new JSONObject());
    }
    void offer() {
        if (available() || !VoiceService.running() || host.isDestroyed()) return;
        NotificationManager manager = host.getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        Intent show = new Intent(host,MainActivity.class).setAction(VISIT);
        PendingIntent open = PendingIntent.getActivity(host, 56, show, PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            manager.notify(56, new Notification.Builder(host,"yiyu-voice")
                .setSmallIcon(android.R.drawable.ic_btn_speak_now).setContentTitle("小鱼在这里").setContentText("轻点和她见面")
                .setContentIntent(open).setAutoCancel(true).setTimeoutAfter(30000).build());
        } catch (RuntimeException ignored) { }
    }
    void resume() {
        resumed = true;
        host.getSystemService(NotificationManager.class).cancel(56);
        refresh();
        if (cameraPending && host.checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) camera(true);
    }
    void pause() {
        resumed = false;
        greeting.pause();
        face.stop();
        unpin("已恢复自动息屏。");
        refresh();
    }
    void release() {
        opened = false;
        pause();
        greeting.stop("");
        host.unregisterReceiver(screen);
    }
    void set(boolean open, boolean move, boolean keep) {
        opened = open;
        motion = move;
        if (!open) { cameraPending = false; face.stop(); }
        if (open) greeting.stop("");
        if (!keep || !open) unpin("");
        else if (!pinned) {
            boolean charging = host.getSystemService(BatteryManager.class).isCharging();
            if (available() && charging) {
                pinned = true;
                main.postDelayed(() -> unpin("亮屏时间已到。"), 1800000);
            } else power(false,"连接充电器后可开启。");
        }
        refresh();
    }
    private void power(boolean on,String note) {
        try { emit("yiyu-stage",new JSONObject().put("kind","power").put("on",on).put("note",note)); }
        catch (org.json.JSONException ignored) { }
    }
    private void unpin(String note) {
        if (!pinned) return;
        main.removeCallbacksAndMessages(null);
        web.setKeepScreenOn(false);
        pinned = false;
        if (opened) power(false,note);
    }
    private void refresh() {
        boolean visible = opened && available();
        if (visible) current=new java.lang.ref.WeakReference<>(this);
        else if (current.get()==this) current.clear();
        web.setKeepScreenOn(visible && pinned);
        if (immersive!=visible && Build.VERSION.SDK_INT >= 30) {
            immersive=visible;
            WindowInsetsController bars = host.getWindow().getInsetsController();
            if (bars != null) {
                if (visible) {
                    bars.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    bars.hide(WindowInsets.Type.systemBars());
                } else bars.show(WindowInsets.Type.systemBars());
            }
        }
        if (visible && motion && !registered) {
            last = 0;
            registered = sensors.registerListener(this,sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER),SensorManager.SENSOR_DELAY_UI);
        } else if ((!visible || !motion) && registered) {
            sensors.unregisterListener(this);
            registered = false;
        }
    }
    @Override public void onAccuracyChanged(Sensor sensor,int accuracy) {}
    @Override public void onSensorChanged(SensorEvent sample) {
        if (!registered || sample.timestamp - last < 50000000) return;
        float x = sample.values[0], y = sample.values[1], z = sample.values[2];
        if (last == 0) { baseX = x; baseY = y; }
        last = sample.timestamp;
        boolean shake = x*x+y*y+z*z > 250 && last - shook > 2500000000L;
        if (shake) shook = last;
        baseX += .018f*(x-baseX);
        baseY += .018f*(y-baseY);
        float dx = bound((x-baseX)/4), dy = bound((y-baseY)/4);
        int rotation = host.getWindowManager().getDefaultDisplay().getRotation();
        try { emit("yiyu-stage",new JSONObject().put("kind","tilt").put("shake",shake)
            .put("x",new float[]{dx,-dy,-dx,dy}[rotation]).put("y",new float[]{dy,dx,-dy,-dx}[rotation])); }
        catch (org.json.JSONException ignored) { }
    }
    private static float bound(float value) { return Math.max(-1,Math.min(1,value)); }
    void camera(boolean on) {
        cameraPending = false;
        if (!on || !opened || !available()) { face.stop(); return; }
        if (host.checkSelfPermission(Manifest.permission.CAMERA)!=PackageManager.PERMISSION_GRANTED) {
            cameraPending = true;
            host.requestPermissions(new String[]{Manifest.permission.CAMERA}, 203);
        } else face.start();
    }
    void permission(int request, boolean granted) {
        if (request == 204) greeting.permission(granted);
        else if (cameraPending) {
            cameraPending = granted;
            if (!granted) face.status(false,"未授权前置镜头，仍可触摸互动。");
            else if (available()) camera(true);
        }
    }
}
