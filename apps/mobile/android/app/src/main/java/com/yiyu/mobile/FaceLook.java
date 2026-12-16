package com.yiyu.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.hardware.camera2.*;
import android.hardware.camera2.params.Face;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.Looper;
import android.util.Size;
import java.util.*;
import org.json.JSONObject;

/** Front camera metadata only. Drain the smallest preview without inspecting pixels. */
final class FaceLook {
    private final Activity host;
    private final RoseStage stage;
    private final Handler main = new Handler(Looper.getMainLooper());
    private int generation;
    private boolean active;
    private CameraDevice device;
    private ImageReader sink;
    private long last;
    FaceLook(Activity host,RoseStage stage) { this.host=host; this.stage=stage; }
    void status(boolean on,String note) {
        try { stage.emit("yiyu-stage",new JSONObject().put("kind","camera").put("on",on).put("note",note)); }
        catch (org.json.JSONException ignored) { }
    }
    void stop() {
        generation++;
        if (device!=null) { device.close(); device=null; }
        if (sink!=null) { sink.close(); sink=null; }
        if (active) status(false,"视线跟随已关闭。");
        active=false;
    }
    private void fail(int id) {
        if (generation!=id) return;
        stop();
        status(false,"前置镜头不可用或不支持人脸定位。可用手指引导视线。");
    }
    @SuppressLint("MissingPermission")
    void start() {
        if (active || !stage.available()) return;
        final int id=++generation;
        active=true;
        status(true,"正在接通前置镜头…");
        CameraManager manager=host.getSystemService(CameraManager.class);
        try {
            for (String name:manager.getCameraIdList()) {
                CameraCharacteristics info=manager.getCameraCharacteristics(name);
                if (!Objects.equals(info.get(CameraCharacteristics.LENS_FACING),CameraCharacteristics.LENS_FACING_FRONT)) continue;
                int mode=Arrays.stream(info.get(CameraCharacteristics.STATISTICS_INFO_AVAILABLE_FACE_DETECT_MODES))
                    .filter(v -> v==CaptureRequest.STATISTICS_FACE_DETECT_MODE_SIMPLE || v==CaptureRequest.STATISTICS_FACE_DETECT_MODE_FULL)
                    .min().orElse(0);
                if (mode==0) continue;
                Size[] sizes=info.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888);
                Size size=Arrays.stream(sizes).min(Comparator.comparingInt(v -> v.getWidth()*v.getHeight())).orElseThrow(IllegalStateException::new);
                Rect bounds=info.get(CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE);
                int orientation=info.get(CameraCharacteristics.SENSOR_ORIENTATION);
                if (bounds==null) continue;
                sink=ImageReader.newInstance(size.getWidth(),size.getHeight(),ImageFormat.YUV_420_888,2);
                sink.setOnImageAvailableListener(reader -> {
                    if (id!=generation) return;
                    try (Image ignored=reader.acquireLatestImage()) { /* no frame is copied */ }
                    catch (IllegalStateException error) { fail(id); }
                },main);
                manager.openCamera(name,new CameraDevice.StateCallback(){
                    @Override public void onOpened(CameraDevice opened) {
                        if (id!=generation) { opened.close(); return; }
                        device=opened;
                        try {
                            CaptureRequest.Builder request=opened.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                            request.addTarget(sink.getSurface());
                            request.set(CaptureRequest.STATISTICS_FACE_DETECT_MODE,mode);
                            opened.createCaptureSession(Collections.singletonList(sink.getSurface()),new CameraCaptureSession.StateCallback(){
                                @Override public void onConfigureFailed(CameraCaptureSession session) { fail(id); }
                                @Override public void onConfigured(CameraCaptureSession session) {
                                    if (id!=generation) { session.close(); return; }
                                    try {
                                        session.setRepeatingRequest(request.build(),new CameraCaptureSession.CaptureCallback(){
                                            @Override public void onCaptureCompleted(CameraCaptureSession session,CaptureRequest request,TotalCaptureResult result) {
                                                if (id==generation) gaze(result.get(CaptureResult.STATISTICS_FACES),bounds,orientation);
                                            }
                                        },main);
                                        status(true,"仅在本次见面时跟随你。");
                                    } catch (Exception error) { fail(id); }
                                }
                            },main);
                        } catch (Exception error) { fail(id); }
                    }
                    @Override public void onDisconnected(CameraDevice camera) { camera.close(); fail(id); }
                    @Override public void onError(CameraDevice camera,int code) { camera.close(); fail(id); }
                },main);
                return;
            }
        } catch (Exception ignored) { }
        fail(id);
    }
    private void gaze(Face[] faces, Rect bounds,int angle) {
        long now=android.os.SystemClock.elapsedRealtime();
        if (now-last<110) return;
        last=now;
        Rect best=null;
        if (faces!=null) for (Face f:faces)
            if (f.getScore()>=50 && (best==null || f.getBounds().width()>best.width())) best=f.getBounds();
        try {
            JSONObject value=new JSONObject().put("kind","face").put("found",best!=null);
            if (best!=null) {
                float x=(best.exactCenterX()-bounds.exactCenterX())/bounds.width()*1.35f;
                float y=(best.exactCenterY()-bounds.exactCenterY())/bounds.height()*1.35f;
                int rotation=(angle/90+host.getWindowManager().getDefaultDisplay().getRotation())%4;
                value.put("x",new float[]{-x,y,x,-y}[rotation]).put("y",new float[]{-y,-x,y,x}[rotation]);
            }
            stage.emit("yiyu-stage",value);
        } catch (org.json.JSONException ignored) { }
    }
}
