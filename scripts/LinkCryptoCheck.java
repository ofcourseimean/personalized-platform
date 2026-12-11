package com.yiyu.mobile;

import java.nio.charset.StandardCharsets;
import java.security.PrivateKey;
import java.util.Arrays;
import javax.crypto.AEADBadTagException;

/** Exercises LinkNativeCrypto against Node/@yiyu/sync WebCrypto vectors and self-tests. */
public final class LinkCryptoCheck {
    public static void main(String[] args) throws Exception {
        if (args.length >= 1 && "emit".equals(args[0])) {
            // args: emit <groupKeyB64> <space> <deviceA> <deviceB> <peerPubRawB64> <routeId> <expires> <plaintextUtf8>
            String groupKey = args[1], space = args[2], devA = args[3], devB = args[4], peerPub = args[5], routeId = args[6];
            long expires = Long.parseLong(args[7]);
            String plain = args[8];
            String[] kp = LinkNativeCrypto.generateKeyPairStrings();
            PrivateKey priv = LinkNativeCrypto.privateKey(kp[0]);
            byte[] aes = LinkNativeCrypto.deriveLinkKey(priv, peerPub, groupKey, space, devA, devB);
            byte[] aad = LinkNativeCrypto.eventContext(routeId, devA, devB, expires);
            String[] sealed = LinkNativeCrypto.seal(aes, aad, plain.getBytes(StandardCharsets.UTF_8));
            String identity = LinkNativeCrypto.buildIdentityJson(space, devA, kp[1], "Android测试", "android", new String[]{"open_app", "notify_reply"});
            String mac = LinkNativeCrypto.hmacConfig(groupKey, "device-link-identity", identity);
            System.out.println(kp[0]);
            System.out.println(kp[1]);
            System.out.println(sealed[0]);
            System.out.println(sealed[1]);
            System.out.println(identity);
            System.out.println(mac);
            return;
        }
        if (args.length >= 1 && "open".equals(args[0])) {
            // args: open <privPkcs8> <groupKeyB64> <space> <deviceA> <deviceB> <peerPubRawB64> <routeId> <expires> <iv> <body>
            PrivateKey priv = LinkNativeCrypto.privateKey(args[1]);
            byte[] aes = LinkNativeCrypto.deriveLinkKey(priv, args[6], args[2], args[3], args[4], args[5]);
            byte[] aad = LinkNativeCrypto.eventContext(args[7], args[5], args[4], Long.parseLong(args[8]));
            byte[] plain = LinkNativeCrypto.open(aes, aad, args[9], args[10]);
            System.out.println(new String(plain, StandardCharsets.UTF_8));
            return;
        }
        String[] a = LinkNativeCrypto.generateKeyPairStrings();
        String[] b = LinkNativeCrypto.generateKeyPairStrings();
        if (LinkNativeCrypto.decode(a[1]).length != 65 || LinkNativeCrypto.decode(a[1])[0] != 0x04) {
            throw new AssertionError("expected 65-byte uncompressed P-256 point");
        }
        String groupKey = LinkNativeCrypto.encode(new byte[32]);
        String space = "00000000-0000-4000-8000-000000000001";
        String devA = "00000000-0000-4000-8000-00000000000a";
        String devB = "00000000-0000-4000-8000-00000000000b";
        byte[] keyAB = LinkNativeCrypto.deriveLinkKey(LinkNativeCrypto.privateKey(a[0]), b[1], groupKey, space, devA, devB);
        byte[] keyBA = LinkNativeCrypto.deriveLinkKey(LinkNativeCrypto.privateKey(b[0]), a[1], groupKey, space, devB, devA);
        if (!Arrays.equals(keyAB, keyBA)) throw new AssertionError("ECDH/HKDF mismatch");

        byte[] aad = LinkNativeCrypto.eventContext("00000000-0000-4000-8000-000000000099", devA, devB, 1900000000000L);
        String[] sealed = LinkNativeCrypto.seal(keyAB, aad, "{\"type\":\"snippet\",\"text\":\"你好\"}".getBytes(StandardCharsets.UTF_8));
        byte[] opened = LinkNativeCrypto.open(keyBA, aad, sealed[0], sealed[1]);
        if (!"{\"type\":\"snippet\",\"text\":\"你好\"}".equals(new String(opened, StandardCharsets.UTF_8))) {
            throw new AssertionError("round-trip decrypt mismatch");
        }
        try {
            LinkNativeCrypto.open(keyBA, LinkNativeCrypto.partContext("00000000-0000-4000-8000-000000000099", devA, devB, 1900000000000L, 0), sealed[0], sealed[1]);
            throw new AssertionError("accepted wrong AAD");
        } catch (AEADBadTagException expected) { }
        String idJson = LinkNativeCrypto.buildIdentityJson(space, devA, a[1], "测试手机", "android", new String[]{"find_file"});
        String mac = LinkNativeCrypto.hmacConfig(groupKey, "device-link-identity", idJson);
        if (!LinkNativeCrypto.verifyConfigHmac(groupKey, "device-link-identity", idJson, mac)) {
            throw new AssertionError("hmac verify failed");
        }
        System.out.println("LinkNativeCrypto: self-check, ECDH/HKDF, AAD & HMAC passed");
    }
}
