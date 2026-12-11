package com.yiyu.mobile;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.interfaces.ECPrivateKey;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Portable JCA crypto matching @yiyu/sync device-link ECDH/HKDF/AES-GCM/HMAC primitives. */
final class LinkNativeCrypto {
    private static final SecureRandom RANDOM = new SecureRandom();

    static byte[] decode(String value) { return Base64.getDecoder().decode(value); }
    static String encode(byte[] value) { return Base64.getEncoder().encodeToString(value); }

    static String[] generateKeyPairStrings() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        KeyPair pair = generator.generateKeyPair();
        return new String[]{
            encode(pair.getPrivate().getEncoded()),
            exportRawPublicKey((ECPublicKey) pair.getPublic())
        };
    }

    static PrivateKey privateKey(String pkcs8Base64) throws Exception {
        return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(decode(pkcs8Base64)));
    }

    static String exportRawPublicKey(ECPublicKey key) {
        ECPoint w = key.getW();
        byte[] raw = new byte[65];
        raw[0] = 0x04;
        copyCoord(w.getAffineX(), raw, 1);
        copyCoord(w.getAffineY(), raw, 33);
        return encode(raw);
    }

    private static void copyCoord(BigInteger value, byte[] dest, int offset) {
        byte[] src = value.toByteArray();
        int len = Math.min(32, src.length);
        int srcOffset = src.length - len;
        System.arraycopy(src, srcOffset, dest, offset + (32 - len), len);
    }

    static PublicKey importRawPublicKey(String rawBase64, ECParameterSpec params) throws Exception {
        byte[] raw = decode(rawBase64);
        if (raw.length != 65 || raw[0] != 0x04) throw new IllegalArgumentException("invalid ec public key");
        BigInteger x = new BigInteger(1, Arrays.copyOfRange(raw, 1, 33));
        BigInteger y = new BigInteger(1, Arrays.copyOfRange(raw, 33, 65));
        return KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(new ECPoint(x, y), params));
    }

    static byte[] deriveLinkKey(PrivateKey localPrivate, String peerRawPublicKey, String groupKeyBase64, String space, String localDevice, String peerDevice) throws Exception {
        if (!(localPrivate instanceof ECPrivateKey ecPriv)) throw new IllegalArgumentException("not ec key");
        PublicKey peerPub = importRawPublicKey(peerRawPublicKey, ecPriv.getParams());
        KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
        agreement.init(localPrivate);
        agreement.doPhase(peerPub, true);
        byte[] shared = agreement.generateSecret();
        byte[] salt = decode(groupKeyBase64);
        if (salt.length != 32) throw new IllegalArgumentException("invalid group key");
        String first = localDevice.compareTo(peerDevice) <= 0 ? localDevice : peerDevice;
        String second = localDevice.compareTo(peerDevice) <= 0 ? peerDevice : localDevice;
        String infoJson = "[\"yiyu-link-v1\"," + jsonQuote(space) + ",[" + jsonQuote(first) + "," + jsonQuote(second) + "]]";
        byte[] info = infoJson.getBytes(StandardCharsets.UTF_8);

        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(shared);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        mac.update(info);
        byte[] derived = mac.doFinal(new byte[]{1});
        Arrays.fill(shared, (byte) 0);
        Arrays.fill(prk, (byte) 0);
        return derived;
    }

    static String[] seal(byte[] aesKey, byte[] aad, byte[] plaintext) throws Exception {
        byte[] iv = new byte[12];
        RANDOM.nextBytes(iv);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(aesKey, "AES"), new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad);
        byte[] body = cipher.doFinal(plaintext);
        return new String[]{encode(iv), encode(body)};
    }

    static byte[] open(byte[] aesKey, byte[] aad, String ivBase64, String bodyBase64) throws Exception {
        byte[] iv = decode(ivBase64);
        if (iv.length != 12) throw new IllegalArgumentException("invalid iv");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, new SecretKeySpec(aesKey, "AES"), new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad);
        return cipher.doFinal(decode(bodyBase64));
    }

    static byte[] eventContext(String id, String from, String to, long expires) {
        return ("[\"yiyu-link-v1\",\"event\"," + jsonQuote(id) + "," + jsonQuote(from) + "," + jsonQuote(to) + "," + expires + ",null]").getBytes(StandardCharsets.UTF_8);
    }

    static byte[] partContext(String id, String from, String to, long expires, int index) {
        return ("[\"yiyu-link-v1\",\"part\"," + jsonQuote(id) + "," + jsonQuote(from) + "," + jsonQuote(to) + "," + expires + "," + index + "]").getBytes(StandardCharsets.UTF_8);
    }

    static String hmacConfig(String groupKeyBase64, String purpose, String rawValueJson) throws Exception {
        byte[] key = decode(groupKeyBase64);
        if (key.length != 32) throw new IllegalArgumentException("invalid group key");
        byte[] msg = ("[\"yiyu-config-v1\"," + jsonQuote(purpose) + "," + rawValueJson + "]").getBytes(StandardCharsets.UTF_8);
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return encode(mac.doFinal(msg));
    }

    static boolean verifyConfigHmac(String groupKeyBase64, String purpose, String rawValueJson, String macBase64) {
        try {
            byte[] expected = decode(hmacConfig(groupKeyBase64, purpose, rawValueJson));
            byte[] actual = decode(macBase64);
            return MessageDigest.isEqual(expected, actual);
        } catch (Exception ignored) {
            return false;
        }
    }

    static String buildIdentityJson(String space, String device, String publicKey, String name, String platform, String[] actions) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\"v\":1,\"space\":").append(jsonQuote(space))
          .append(",\"device\":").append(jsonQuote(device))
          .append(",\"publicKey\":").append(jsonQuote(publicKey))
          .append(",\"name\":").append(jsonQuote(name))
          .append(",\"platform\":").append(jsonQuote(platform))
          .append(",\"actions\":[");
        for (int i = 0; i < actions.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(jsonQuote(actions[i]));
        }
        sb.append("]}");
        return sb.toString();
    }

    static String sha256Hex(byte[] data) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) sb.append(String.format("%02x", b & 0xff));
        return sb.toString();
    }

    static String jsonQuote(String value) {
        if (value == null) return "null";
        StringBuilder sb = new StringBuilder(value.length() + 4);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) sb.append(String.format("\\u%04x", (int) c));
                    else sb.append(c);
                }
            }
        }
        sb.append('"');
        return sb.toString();
    }
}
