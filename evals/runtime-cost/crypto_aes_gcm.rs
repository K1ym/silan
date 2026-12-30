// Pure safe std-only AES-256-GCM + HKDF-SHA256 compartment artifact envelope decryptor
// (zero external crates, zero unsafe). Authenticates and decrypts `.enc.json` files produced
// by `packages/ports/src/effects/envelope-store.ts` (`CompartmentEnvelopeStore`).

const KDF_INFO: &[u8] = b"silan-artifact-envelope-v1";

// --- FIPS 180-4 SHA-256 ---

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for i in 0..16 {
        let j = i * 4;
        w[i] = u32::from_be_bytes([block[j], block[j + 1], block[j + 2], block[j + 3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);
        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }
    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

pub fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut buf = [0u8; 64];
    let mut buf_len = 0usize;
    let mut total_len = 0u64;

    for part in parts {
        total_len += part.len() as u64;
        let mut offset = 0usize;
        while offset < part.len() {
            let take = (64 - buf_len).min(part.len() - offset);
            buf[buf_len..buf_len + take].copy_from_slice(&part[offset..offset + take]);
            buf_len += take;
            offset += take;
            if buf_len == 64 {
                sha256_compress(&mut state, &buf);
                buf_len = 0;
            }
        }
    }

    buf[buf_len] = 0x80;
    buf_len += 1;
    if buf_len > 56 {
        buf[buf_len..64].fill(0);
        sha256_compress(&mut state, &buf);
        buf_len = 0;
    }
    buf[buf_len..56].fill(0);
    buf[56..64].copy_from_slice(&(total_len * 8).to_be_bytes());
    sha256_compress(&mut state, &buf);

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

fn hmac_sha256(key: &[u8], msg_parts: &[&[u8]]) -> [u8; 32] {
    let mut k_pad = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(&[key]);
        k_pad[..32].copy_from_slice(&hashed);
    } else {
        k_pad[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_pad[i];
        opad[i] ^= k_pad[i];
    }
    let mut inner_parts: Vec<&[u8]> = Vec::with_capacity(msg_parts.len() + 1);
    inner_parts.push(&ipad);
    inner_parts.extend_from_slice(msg_parts);
    let inner = sha256(&inner_parts);
    sha256(&[&opad, &inner])
}

/// RFC 5869 HKDF-SHA256 deriving a 32-byte subkey for `silan-artifact-envelope-v1`.
fn hkdf_sha256_32(ikm: &[u8; 32], salt: &[u8; 16], info: &[u8]) -> [u8; 32] {
    let prk = hmac_sha256(salt, &[ikm]);
    hmac_sha256(&prk, &[info, &[0x01u8]])
}

// --- FIPS 197 AES-256 (encrypt-block only, as GCM CTR & GHASH only invoke forward cipher) ---

const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_RCON: [u8; 8] = [0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];

#[inline]
fn xtime(x: u8) -> u8 {
    (x << 1) ^ (((x >> 7) & 1).wrapping_neg() & 0x1b)
}

struct Aes256 {
    round_keys: [[u8; 16]; 15],
}

impl Aes256 {
    fn new(key: &[u8; 32]) -> Self {
        let mut w = [0u8; 240];
        w[..32].copy_from_slice(key);
        let mut i = 8usize;
        while i < 60 {
            let prev = i * 4 - 4;
            let mut t = [w[prev], w[prev + 1], w[prev + 2], w[prev + 3]];
            if i % 8 == 0 {
                t = [
                    AES_SBOX[t[1] as usize] ^ AES_RCON[i / 8],
                    AES_SBOX[t[2] as usize],
                    AES_SBOX[t[3] as usize],
                    AES_SBOX[t[0] as usize],
                ];
            } else if i % 8 == 4 {
                t = [
                    AES_SBOX[t[0] as usize],
                    AES_SBOX[t[1] as usize],
                    AES_SBOX[t[2] as usize],
                    AES_SBOX[t[3] as usize],
                ];
            }
            let base = (i - 8) * 4;
            let dst = i * 4;
            for k in 0..4 {
                w[dst + k] = w[base + k] ^ t[k];
            }
            i += 1;
        }
        let mut round_keys = [[0u8; 16]; 15];
        for r in 0..15 {
            round_keys[r].copy_from_slice(&w[r * 16..(r + 1) * 16]);
        }
        Self { round_keys }
    }

    #[inline]
    fn encrypt_block(&self, input: &[u8; 16]) -> [u8; 16] {
        let mut s = *input;
        for i in 0..16 {
            s[i] ^= self.round_keys[0][i];
        }
        for r in 1..14 {
            let t = [
                AES_SBOX[s[0] as usize],  AES_SBOX[s[5] as usize],  AES_SBOX[s[10] as usize], AES_SBOX[s[15] as usize],
                AES_SBOX[s[4] as usize],  AES_SBOX[s[9] as usize],  AES_SBOX[s[14] as usize], AES_SBOX[s[3] as usize],
                AES_SBOX[s[8] as usize],  AES_SBOX[s[13] as usize], AES_SBOX[s[2] as usize],  AES_SBOX[s[7] as usize],
                AES_SBOX[s[12] as usize], AES_SBOX[s[1] as usize],  AES_SBOX[s[6] as usize],  AES_SBOX[s[11] as usize],
            ];
            let rk = &self.round_keys[r];
            for col in 0..4 {
                let c = col * 4;
                let (a0, a1, a2, a3) = (t[c], t[c + 1], t[c + 2], t[c + 3]);
                let all = a0 ^ a1 ^ a2 ^ a3;
                s[c] = a0 ^ all ^ xtime(a0 ^ a1) ^ rk[c];
                s[c + 1] = a1 ^ all ^ xtime(a1 ^ a2) ^ rk[c + 1];
                s[c + 2] = a2 ^ all ^ xtime(a2 ^ a3) ^ rk[c + 2];
                s[c + 3] = a3 ^ all ^ xtime(a3 ^ a0) ^ rk[c + 3];
            }
        }
        let t = [
            AES_SBOX[s[0] as usize],  AES_SBOX[s[5] as usize],  AES_SBOX[s[10] as usize], AES_SBOX[s[15] as usize],
            AES_SBOX[s[4] as usize],  AES_SBOX[s[9] as usize],  AES_SBOX[s[14] as usize], AES_SBOX[s[3] as usize],
            AES_SBOX[s[8] as usize],  AES_SBOX[s[13] as usize], AES_SBOX[s[2] as usize],  AES_SBOX[s[7] as usize],
            AES_SBOX[s[12] as usize], AES_SBOX[s[1] as usize],  AES_SBOX[s[6] as usize],  AES_SBOX[s[11] as usize],
        ];
        let rk = &self.round_keys[14];
        for i in 0..16 {
            s[i] = t[i] ^ rk[i];
        }
        s
    }
}

// --- NIST SP 800-38D GHASH (4-bit Shoup table acceleration, pure safe Rust) ---

const GCM_REDUCE_4BIT: [u16; 16] = [
    0x0000, 0x1c20, 0x3840, 0x2460, 0x7080, 0x6ca0, 0x48c0, 0x54e0,
    0xe100, 0xfd20, 0xd940, 0xc560, 0x9180, 0x8da0, 0xa9c0, 0xb5e0,
];

fn ghash_mul_single(x: u128, h: u128) -> u128 {
    let mut z = 0u128;
    let mut v = h;
    for i in 0..128 {
        if ((x >> (127 - i)) & 1) != 0 {
            z ^= v;
        }
        let lsb = v & 1;
        v >>= 1;
        if lsb != 0 {
            v ^= 0xe100_0000_0000_0000_0000_0000_0000_0000u128;
        }
    }
    z
}

struct GhashTable {
    m: [u128; 16],
}

impl GhashTable {
    fn new(h_bytes: &[u8; 16]) -> Self {
        let h = u128::from_be_bytes(*h_bytes);
        let mut m = [0u128; 16];
        // nibble b represents the 4-bit polynomial b3 + b2*x + b1*x^2 + b0*x^3 (MSB-first in GCM)
        for nib in 1..16usize {
            let poly = (nib as u128) << 124;
            m[nib] = ghash_mul_single(poly, h);
        }
        Self { m }
    }

    #[inline]
    fn mul(&self, x: u128) -> u128 {
        let xb = x.to_be_bytes();
        let mut z = 0u128;
        // Process from least-significant byte (byte 15, bits 120..127) down to byte 0 (bits 0..7)
        for i in (0..16).rev() {
            let byte = xb[i];
            let lo_nib = (byte & 0x0F) as usize;
            let rem1 = (z & 0x0F) as usize;
            z = (z >> 4) ^ ((GCM_REDUCE_4BIT[rem1] as u128) << 112) ^ self.m[lo_nib];

            let hi_nib = (byte >> 4) as usize;
            let rem2 = (z & 0x0F) as usize;
            z = (z >> 4) ^ ((GCM_REDUCE_4BIT[rem2] as u128) << 112) ^ self.m[hi_nib];
        }
        z
    }

    fn absorb(&self, mut acc: u128, data: &[u8]) -> u128 {
        let mut chunks = data.chunks_exact(16);
        for blk in &mut chunks {
            let mut b = [0u8; 16];
            b.copy_from_slice(blk);
            acc = self.mul(acc ^ u128::from_be_bytes(b));
        }
        let rem = chunks.remainder();
        if !rem.is_empty() {
            let mut b = [0u8; 16];
            b[..rem.len()].copy_from_slice(rem);
            acc = self.mul(acc ^ u128::from_be_bytes(b));
        }
        acc
    }
}

pub fn decode_hex(hex_str: &str) -> Result<Vec<u8>, String> {
    if hex_str.len() % 2 != 0 {
        return Err("odd-length hex string".to_string());
    }
    let bytes = hex_str.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let hex_val = |b: u8| -> Result<u8, String> {
        match b {
            b'0'..=b'9' => Ok(b - b'0'),
            b'a'..=b'f' => Ok(b - b'a' + 10),
            b'A'..=b'F' => Ok(b - b'A' + 10),
            _ => Err("invalid hex digit".to_string()),
        }
    };
    let mut i = 0usize;
    while i < bytes.len() {
        let hi = hex_val(bytes[i])?;
        let lo = hex_val(bytes[i + 1])?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

pub fn decrypt_artifact_envelope(
    kek: &[u8; 32],
    salt: &[u8; 16],
    iv: &[u8; 12],
    tag: &[u8; 16],
    aad: &[u8],
    ciphertext: &[u8],
) -> Result<Vec<u8>, String> {
    let subkey = hkdf_sha256_32(kek, salt, KDF_INFO);
    let cipher = Aes256::new(&subkey);
    let h_block = cipher.encrypt_block(&[0u8; 16]);
    let ghash = GhashTable::new(&h_block);

    let mut acc = 0u128;
    acc = ghash.absorb(acc, aad);
    acc = ghash.absorb(acc, ciphertext);
    let mut len_blk = [0u8; 16];
    len_blk[..8].copy_from_slice(&((aad.len() as u64) * 8).to_be_bytes());
    len_blk[8..].copy_from_slice(&((ciphertext.len() as u64) * 8).to_be_bytes());
    acc = ghash.mul(acc ^ u128::from_be_bytes(len_blk));

    let mut j0 = [0u8; 16];
    j0[..12].copy_from_slice(iv);
    j0[15] = 1;
    let s_j0 = cipher.encrypt_block(&j0);
    let expected_tag = (acc ^ u128::from_be_bytes(s_j0)).to_be_bytes();

    // Constant-time authentication tag comparison BEFORE releasing plaintext
    let mut diff = 0u8;
    for i in 0..16 {
        diff |= tag[i] ^ expected_tag[i];
    }
    if diff != 0 {
        return Err("CorruptArtifactEnvelope: AES-256-GCM authentication tag mismatch".to_string());
    }

    let mut plaintext = vec![0u8; ciphertext.len()];
    let mut ctr = 2u32;
    let mut cb = [0u8; 16];
    cb[..12].copy_from_slice(iv);
    let mut offset = 0usize;
    while offset < ciphertext.len() {
        cb[12..16].copy_from_slice(&ctr.to_be_bytes());
        ctr = ctr.wrapping_add(1);
        let ks = cipher.encrypt_block(&cb);
        let take = (ciphertext.len() - offset).min(16);
        for k in 0..take {
            plaintext[offset + k] = ciphertext[offset + k] ^ ks[k];
        }
        offset += take;
    }
    Ok(plaintext)
}
