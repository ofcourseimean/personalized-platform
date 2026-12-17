package com.yiyu.mobile;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.channels.FileChannel;
import java.nio.file.LinkOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.Comparator;

final class DownloadSelectionCheck {
    private static void expect(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static Path add(Path dir, String name, long seconds) throws Exception {
        Path file = Files.writeString(dir.resolve(name), "sample");
        return Files.setLastModifiedTime(file, FileTime.fromMillis(seconds * 1000));
    }

    private static DownloadSelection.Result scan(Path dir, String exact) throws Exception {
        return DownloadSelection.find(dir.toFile(), exact, file -> {
            BasicFileAttributes stat = Files.readAttributes(file.toPath(), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            return stat.isRegularFile() ? new DownloadSelection.Item(file.getName(), stat.size(), stat.lastModifiedTime().toMillis()) : null;
        });
    }

    private static DownloadSelection.Item find(Path dir, String exact) throws Exception {
        return scan(dir, exact).item();
    }

    private static void pinnedLookup(Path dir) throws Exception {
        Path descriptors = Path.of("/proc/self/fd");
        if (!Files.isDirectory(descriptors)) return;
        try (var handle = FileChannel.open(dir); var paths = Files.list(descriptors)) {
            Path pinned = paths.filter(path -> {
                try { return Files.isSameFile(dir, path); }
                catch (IOException unavailable) { return false; }
            }).findFirst().orElseThrow().resolve(".");
            expect(handle.isOpen() && find(pinned, "").name().equals("two.pdf"), "pinned directory lookup");
        }
    }

    public static void main(String[] args) throws Exception {
        Path temp = Files.createTempDirectory("yiyu-download-check");
        try {
            Path dir = Files.createDirectory(temp.resolve("Download"));
            Path outside = add(temp, "outside.pdf", 100);
            Files.createSymbolicLink(dir.resolve("link.pdf"), outside);
            add(Files.createDirectory(dir.resolve("child")), "nested.pdf", 90);
            add(dir, "half.CRDOWNLOAD", 80);
            add(dir, "still-downloading.pdf", 70);
            add(dir, "still-downloading.pdf.aria2", 60);
            add(dir, ".hidden.txt", 50);
            Files.createFile(dir.resolve("empty.pdf"));
            expect(find(dir, "") == null, "skip links, nested, unfinished, hidden and empty files");
            try {
                find(outside, "");
                throw new AssertionError("failed directory list is not an empty result");
            } catch (IOException expected) { /* The UI must offer retry or a single file. */ }
            add(dir, "one.txt", 10);
            add(dir, "two.pdf", 20);
            expect(find(dir, "").name().equals("two.pdf"), "newest by modification time");
            pinnedLookup(dir);
            for (String unsafe : new String[]{"../outside.pdf", "link.pdf", "child/nested.pdf", "half.CRDOWNLOAD", ".hidden.txt", "one", "ONE.txt"})
                expect(find(dir, unsafe) == null, "unsafe or inexact " + unsafe);
            add(dir, "tie.pdf", 20);
            expect(scan(dir, "").tied() && find(dir, "") == null, "ambiguous newest");
            expect(find(dir, "one.txt").name().equals("one.txt"), "exact name wins despite tie");
            try (RandomAccessFile huge = new RandomAccessFile(dir.resolve("huge.zip").toFile(), "rw")) {
                huge.setLength(DownloadSelection.LIMIT + 1);
            }
            expect(find(dir, "").size() > DownloadSelection.LIMIT, "do not substitute an older file");
        } finally {
            try (var tree = Files.walk(temp)) {
                for (Path path : tree.sorted(Comparator.reverseOrder()).toList()) Files.delete(path);
            }
        }
        System.out.println("Download selection checks passed");
    }
}
