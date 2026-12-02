package com.yiyu.mobile;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

final class PhoneTaskOverlay {
    private final Context context;
    private final WindowManager manager;
    private final LinearLayout surface, controls;
    private final TextView status;
    private final ImageView preview;
    private Bitmap image;
    private boolean attached;

    PhoneTaskOverlay(Context context) {
        this.context = context;
        manager = context.getSystemService(WindowManager.class);
        surface = new LinearLayout(context); surface.setOrientation(LinearLayout.VERTICAL);
        surface.setPadding(dp(14), dp(9), dp(14), dp(4));
        GradientDrawable paper = new GradientDrawable(); paper.setColor(0xfaf4f1e9); paper.setCornerRadius(dp(15)); paper.setStroke(dp(1), 0xffcfc6b5);
        surface.setBackground(paper); surface.setElevation(dp(8));
        status = new TextView(context); status.setTextColor(0xff3e463c); status.setTextSize(14); status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        surface.addView(status);
        preview = new ImageView(context); preview.setScaleType(ImageView.ScaleType.FIT_CENTER); preview.setContentDescription("当前应用画面，仅在手机预览"); preview.setVisibility(View.GONE);
        surface.addView(preview, new LinearLayout.LayoutParams(-1, dp(214)));
        controls = new LinearLayout(context); controls.setGravity(Gravity.END); surface.addView(controls);
    }

    boolean show() {
        if (attached) return true;
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            Math.min(dp(332), context.getResources().getDisplayMetrics().widthPixels - dp(24)), -2,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_SECURE,
            PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.END; params.x = dp(12); params.y = dp(24);
        try { manager.addView(surface, params); attached = true; return true; }
        catch (RuntimeException unavailable) { return false; }
    }

    void update(String message) { status.setText(message); controls.removeAllViews(); }
    void action(String label, Runnable action) {
        Button button = new Button(context); button.setText(label); button.setAllCaps(false); button.setTextSize(13);
        button.setPadding(dp(5), 0, dp(5), 0); button.setMinWidth(dp(48)); button.setMinimumWidth(dp(48));
        button.setTextColor(Color.rgb(62, 82, 69)); button.setOnClickListener(view -> action.run()); controls.addView(button);
    }

    void preview(Bitmap picture) {
        if (!attached) { if (picture != null) picture.recycle(); return; }
        Bitmap previous = image;
        image = picture; preview.setImageBitmap(picture); preview.setVisibility(picture == null ? View.GONE : View.VISIBLE);
        if (previous != null) previous.recycle();
    }
    void hide() {
        preview(null);
        if (attached) { attached = false; try { manager.removeView(surface); } catch (RuntimeException ignored) { } }
    }
    private int dp(int value) { return Math.round(value * context.getResources().getDisplayMetrics().density); }
}
