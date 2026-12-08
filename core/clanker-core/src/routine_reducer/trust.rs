use serde::Serialize;

use super::{Env, Routine, Step};

/// Matches the JavaScript gate trust hash, including JSON field and UTF-16 key order.
pub fn gate_trust_fingerprint(routine: &Routine) -> Option<String> {
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Payload<'a> {
        version: u8,
        default_env: Vec<(&'a str, &'a str)>,
        gates: Vec<Gate<'a>>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Gate<'a> {
        id: &'a str,
        commands: &'a [String],
        env: Vec<(&'a str, &'a str)>,
        timeout_minutes: Option<u32>,
    }

    fn sorted(env: Option<&Env>) -> Vec<(&str, &str)> {
        let mut pairs: Vec<_> = env
            .into_iter()
            .flatten()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        pairs.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
        pairs
    }

    let gates: Vec<_> = routine
        .steps
        .iter()
        .filter_map(|step| match step {
            Step::Gate(gate) => Some(Gate {
                id: &gate.id,
                commands: &gate.commands,
                env: sorted(gate.env.as_ref()),
                timeout_minutes: gate.timeout_minutes,
            }),
            _ => None,
        })
        .collect();
    if gates.is_empty() {
        return None;
    }
    let payload = Payload {
        version: 1,
        default_env: sorted(routine.defaults.env.as_ref()),
        gates,
    };
    let bytes =
        serde_json::to_vec(&payload).expect("gate trust payload contains only JSON primitives");
    Some(
        sha256(bytes)
            .iter()
            .map(|word| format!("{word:08x}"))
            .collect(),
    )
}

// SHA-256 compression and padding (FIPS 180-4), used only for the existing gate trust format.
fn sha256(mut bytes: Vec<u8>) -> [u32; 8] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut hash: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bits = bytes.len() as u64 * 8;
    bytes.push(0x80);
    bytes.resize((bytes.len() + 8).div_ceil(64) * 64 - 8, 0);
    bytes.extend(bits.to_be_bytes());
    for block in bytes.chunks_exact(64) {
        let mut words = [0u32; 64];
        for (word, chunk) in words.iter_mut().zip(block.chunks_exact(4)) {
            *word = u32::from_be_bytes(chunk.try_into().expect("four-byte word"));
        }
        for i in 16..64 {
            let x = words[i - 15];
            let y = words[i - 2];
            words[i] = words[i - 16]
                .wrapping_add(x.rotate_right(7) ^ x.rotate_right(18) ^ (x >> 3))
                .wrapping_add(words[i - 7])
                .wrapping_add(y.rotate_right(17) ^ y.rotate_right(19) ^ (y >> 10));
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = hash;
        for (word, k) in words.into_iter().zip(K) {
            let first = h
                .wrapping_add(e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25))
                .wrapping_add((e & f) ^ (!e & g))
                .wrapping_add(k)
                .wrapping_add(word);
            let second = (a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22))
                .wrapping_add((a & b) ^ (a & c) ^ (b & c));
            [a, b, c, d, e, f, g, h] = [
                first.wrapping_add(second),
                a,
                b,
                c,
                d.wrapping_add(first),
                e,
                f,
                g,
            ];
        }
        for (word, result) in hash.iter_mut().zip([a, b, c, d, e, f, g, h]) {
            *word = word.wrapping_add(result);
        }
    }
    hash
}
