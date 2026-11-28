#[path = "../../src-tauri/src/local_review_rules.rs"]
mod rules;

const INPUT_BYTES: usize = 256 * 1024;
const OUTPUT_BYTES: usize = 16 * 1024;

#[no_mangle]
pub extern "C" fn allocate_source(len: u32) -> u32 {
    if len as usize > INPUT_BYTES {
        return 0;
    }
    let buffer = vec![0_u8; len as usize].into_boxed_slice();
    Box::into_raw(buffer).cast::<u8>() as u32
}

#[no_mangle]
pub extern "C" fn inspect_source(pointer: u32, length: u32) -> u64 {
    if pointer == 0 || length as usize > INPUT_BYTES {
        return 0;
    }
    // The host writes an allocated byte buffer into this fresh instance's
    // linear memory. The instance is discarded as soon as the result is read.
    let source = unsafe { std::slice::from_raw_parts(pointer as *const u8, length as usize) };
    let Ok(text) = std::str::from_utf8(source) else {
        return 0;
    };
    let Ok(payload) = serde_json::to_vec(&rules::inspect(text)) else {
        return 0;
    };
    if payload.len() > OUTPUT_BYTES {
        return 0;
    }
    let size = payload.len() as u64;
    let pointer = Box::into_raw(payload.into_boxed_slice()).cast::<u8>() as u64;
    (size << 32) | pointer
}
