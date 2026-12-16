package com.yiyu.mobile;

import android.media.*;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.atomic.AtomicIntegerArray;

/** Decode a private copy off the playback thread. Only 50ms energy buckets reach the renderer. */
final class SpeechEnvelope implements Runnable {
    private final AtomicIntegerArray levels = new AtomicIntegerArray(10000);
    private final MemoryAudio source;
    private volatile boolean stopped;
    SpeechEnvelope(byte[] mp3) { source = new MemoryAudio(mp3.clone()); }
    float at(int ms) {
        int index = ms / 50;
        return index<0 || index>=levels.length() ? -1 : (levels.get(index)-1)/100f;
    }
    void stop() { stopped=true; }

    @Override public void run() {
        MediaExtractor stream = new MediaExtractor();
        MediaCodec decoder = null;
        try {
            stream.setDataSource(source);
            if (stream.getTrackCount()==0) return;
            stream.selectTrack(0);
            MediaFormat format=stream.getTrackFormat(0);
            decoder=MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
            decoder.configure(format,null,null,0);
            decoder.start();
            MediaCodec.BufferInfo info=new MediaCodec.BufferInfo();
            boolean eof=false;
            long start=stream.getSampleTime(), deadline=android.os.SystemClock.elapsedRealtime()+15000;
            while (!stopped && android.os.SystemClock.elapsedRealtime()<deadline) {
                int in=eof ? -1 : decoder.dequeueInputBuffer(3000);
                if (in>=0) {
                    int size=stream.readSampleData(decoder.getInputBuffer(in),0);
                    eof=size<0;
                    decoder.queueInputBuffer(in,0,Math.max(0,size),eof?0:stream.getSampleTime(),eof?MediaCodec.BUFFER_FLAG_END_OF_STREAM:0);
                    if (!eof) stream.advance();
                }
                int out=decoder.dequeueOutputBuffer(info,3000);
                if (out<0) continue;
                int index=(int)((info.presentationTimeUs-start)/50000);
                if (index>=0 && index<levels.length() && info.size>=2) {
                    ByteBuffer bytes=decoder.getOutputBuffer(out).order(ByteOrder.nativeOrder());
                    double sum=0;
                    while (bytes.remaining()>=2) { double v=bytes.getShort(); sum+=v*v; }
                    int amount=(int)Math.min(95,Math.sqrt(sum/(info.size/2))/41);
                    levels.set(index,1+Math.max(amount,levels.get(index)-1));
                }
                decoder.releaseOutputBuffer(out,false);
                if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM)!=0) break;
            }
        } catch (Exception ignored) { /* The player continues with a quiet, procedural mouth movement. */ }
        finally {
            source.close();
            stream.release();
            if (decoder!=null) decoder.release();
        }
    }
}
