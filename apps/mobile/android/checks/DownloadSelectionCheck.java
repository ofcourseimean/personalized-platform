package com.yiyu.mobile;

import java.io.RandomAccessFile;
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
            expect(DownloadSelection.find(dir.toFile(), "") == null, "skip links, nested, unfinished, hidden and empty files");
            add(dir, "one.txt", 10);
            add(dir, "two.pdf", 20);
            expect(DownloadSelection.find(dir.toFile(), "").name().equals("two.pdf"), "newest by modification time");
            for (String unsafe : new String[]{"../outside.pdf", "link.pdf", "child/nested.pdf", "half.CRDOWNLOAD", ".hidden.txt", "one", "ONE.txt"})
                expect(DownloadSelection.find(dir.toFile(), unsafe) == null, "unsafe or inexact " + unsafe);
            add(dir, "tie.pdf", 20);
            expect(DownloadSelection.find(dir.toFile(), "") == null, "ambiguous newest");
            expect(DownloadSelection.find(dir.toFile(), "one.txt").name().equals("one.txt"), "exact name wins despite tie");
            try (RandomAccessFile huge = new RandomAccessFile(dir.resolve("huge.zip").toFile(), "rw")) {
                huge.setLength(DownloadSelection.LIMIT + 1);
            }
            expect(DownloadSelection.find(dir.toFile(), "").size() > DownloadSelection.LIMIT, "do not substitute an older file");
        } finally {
            try (var tree = Files.walk(temp)) {
                for (Path path : tree.sorted(Comparator.reverseOrder()).toList()) Files.delete(path);
            }
        }
        System.out.println("Download selection checks passed");
    }
}
