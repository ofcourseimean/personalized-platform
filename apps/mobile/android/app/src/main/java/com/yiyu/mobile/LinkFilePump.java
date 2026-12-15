package com.yiyu.mobile;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

/** Polling must keep updating presence even if a large encrypted file is still downloading. */
final class LinkFilePump implements AutoCloseable {
    // Each scan reads the current persistent inbox. At most one follow-up scan is needed.
    private final ThreadPoolExecutor worker = new ThreadPoolExecutor(0, 1, 15, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(1), task -> new Thread(task, "yiyu-link-files"),
        new ThreadPoolExecutor.DiscardPolicy());
    private final Runnable scan;

    LinkFilePump(Runnable scan) { this.scan = scan; }
    void schedule() { worker.execute(scan); }
    @Override public void close() { worker.shutdownNow(); }
}
