package com.yiyu.mobile;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

public final class LinkFilePumpCheck {
    public static void main(String[] args) throws Exception {
        CountDownLatch started = new CountDownLatch(1), release = new CountDownLatch(1);
        CountDownLatch next = new CountDownLatch(1), stopped = new CountDownLatch(1);
        AtomicInteger scans = new AtomicInteger();
        try (LinkFilePump pump = new LinkFilePump(() -> {
            try {
                if (scans.incrementAndGet() == 1) {
                    started.countDown();
                    release.await();
                } else {
                    next.countDown();
                    new CountDownLatch(1).await();
                }
            } catch (InterruptedException expected) { stopped.countDown(); }
        })) {
            pump.schedule();
            if (!started.await(2, TimeUnit.SECONDS)) throw new AssertionError("missing scan");
            for (int heartbeat = 0; heartbeat < 100; heartbeat++) pump.schedule();
            if (scans.get() != 1) throw new AssertionError("parallel download");
            release.countDown();
            if (!next.await(2, TimeUnit.SECONDS)) throw new AssertionError("lost follow-up");
        }
        if (!stopped.await(2, TimeUnit.SECONDS) || scans.get() != 2) throw new AssertionError("not stopped");
        System.out.println("Blocked file scan, independent heartbeats, deferred scan and shutdown passed");
    }
}
