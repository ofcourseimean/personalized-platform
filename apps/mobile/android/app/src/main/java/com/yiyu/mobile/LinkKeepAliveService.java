package com.yiyu.mobile;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

public final class LinkKeepAliveService extends Service {
    private static final String CHANNEL_ID = "yiyu_link_keepalive";
    private static final String ACTION_STOP = "com.yiyu.mobile.STOP_LINK_KEEPALIVE";
    private static final int NOTIFICATION_ID = 412;
    private static final Object MONITOR = new Object();

    private volatile boolean running;
    private Thread worker;

    static boolean isEnabled(Context context) {
        return context.getSharedPreferences(NotificationMirrorService.PREFS, MODE_PRIVATE)
            .getBoolean(NotificationMirrorService.KEY_KEEP_ALIVE, false);
    }

    static boolean setEnabled(Context context, boolean enabled) {
        SharedPreferences prefs = context.getSharedPreferences(NotificationMirrorService.PREFS, MODE_PRIVATE);
        if (!prefs.edit().putBoolean(NotificationMirrorService.KEY_KEEP_ALIVE, enabled).commit()) return false;
        Intent service = new Intent(context, LinkKeepAliveService.class);
        if (enabled) {
            try {
                context.startForegroundService(service);
            } catch (RuntimeException error) {
                prefs.edit().putBoolean(NotificationMirrorService.KEY_KEEP_ALIVE, false).apply();
                return false;
            }
        } else {
            context.stopService(service);
        }
        return true;
    }

    static void syncStartup(Context context) {
        if (!isEnabled(context)) return;
        try {
            context.startForegroundService(new Intent(context, LinkKeepAliveService.class));
        } catch (RuntimeException ignored) { }
    }

    static void setAppForeground(boolean foreground) {
        synchronized (MONITOR) {
            MONITOR.notifyAll();
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            getSharedPreferences(NotificationMirrorService.PREFS, MODE_PRIVATE)
                .edit().putBoolean(NotificationMirrorService.KEY_KEEP_ALIVE, false).apply();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!isEnabled(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        startWorker();
        return START_STICKY;
    }

    private void startWorker() {
        if (running && worker != null && worker.isAlive()) return;
        running = true;
        worker = new Thread(() -> {
            long backoffMs = 2_000L;
            while (running) {
                if (MainActivity.foreground) {
                    synchronized (MONITOR) {
                        if (running && MainActivity.foreground) {
                            try { MONITOR.wait(10_000L); } catch (InterruptedException ignored) { break; }
                        }
                    }
                    continue;
                }
                try {
                    LinkBackgroundClient.pollOnce(getApplicationContext(), 25_000);
                    backoffMs = 2_000L;
                } catch (Exception ignored) {
                    if (!running) break;
                    synchronized (MONITOR) {
                        if (running && !MainActivity.foreground) {
                            try { MONITOR.wait(backoffMs); } catch (InterruptedException e) { break; }
                        }
                    }
                    backoffMs = Math.min(backoffMs * 2L, 15_000L);
                }
            }
        }, "yiyu-link-keepalive");
        worker.start();
    }

    private Notification buildNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "一隅跨端后台在线", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        PendingIntent openApp = PendingIntent.getActivity(
            this, 40, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        PendingIntent stopIntent = PendingIntent.getService(
            this, 41, new Intent(this, LinkKeepAliveService.class).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("一隅 · 跨端实时同步运行中")
            .setContentText("息屏或切换应用时保持手机与电脑连通")
            .setContentIntent(openApp)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(null, "停止后台保活", stopIntent).build())
            .build();
    }

    @Override
    public void onDestroy() {
        running = false;
        synchronized (MONITOR) { MONITOR.notifyAll(); }
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
