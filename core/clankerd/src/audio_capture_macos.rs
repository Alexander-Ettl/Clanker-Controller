//! macOS native microphone discovery and 16 kHz mono s16le capture via Apple system frameworks
//! (`CoreAudio`, `AudioToolbox`, `CoreFoundation`, `AVFoundation`).
//!
//! Zero external crates and zero `ffmpeg` binary required; links cleanly for both
//! `x86_64-apple-darwin` and `aarch64-apple-darwin` cross-compiles on macOS runners.

use std::ffi::{c_char, c_void, CStr, CString};
use std::mem::{offset_of, size_of};
use std::ptr::{null, null_mut};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::Arc;
use std::time::Duration;

use crate::audio_capture::{
    signal_stop_requested, AudioDevicesReport, AudioInputDevice, BITS_PER_SAMPLE, BYTES_PER_SAMPLE,
    CHANNELS, SAMPLE_RATE,
};

type OSStatus = i32;
type AudioObjectID = u32;
type AudioDeviceID = AudioObjectID;
type AudioQueueRef = *mut c_void;
type CFTypeRef = *const c_void;
type CFStringRef = *const c_void;
type CFAllocatorRef = *const c_void;
type CFIndex = isize;
type CFStringEncoding = u32;

const K_CF_STRING_ENCODING_UTF8: CFStringEncoding = 0x0800_0100;
const K_AUDIO_OBJECT_SYSTEM_OBJECT: AudioObjectID = 1;
const K_AUDIO_OBJECT_UNKNOWN: AudioObjectID = 0;

const fn fourcc(bytes: &[u8; 4]) -> u32 {
    u32::from_be_bytes(*bytes)
}

const K_AUDIO_HARDWARE_PROPERTY_DEVICES: u32 = fourcc(b"dev#");
const K_AUDIO_HARDWARE_PROPERTY_DEFAULT_INPUT_DEVICE: u32 = fourcc(b"dIn ");
const K_AUDIO_OBJECT_PROPERTY_NAME: u32 = fourcc(b"lnam");
const K_AUDIO_DEVICE_PROPERTY_DEVICE_UID: u32 = fourcc(b"uid ");
const K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION: u32 = fourcc(b"slay");
const K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL: u32 = fourcc(b"glob");
const K_AUDIO_OBJECT_PROPERTY_SCOPE_INPUT: u32 = fourcc(b"inpt");
const K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN: u32 = 0;

const K_AUDIO_FORMAT_LINEAR_PCM: u32 = fourcc(b"lpcm");
const K_LINEAR_PCM_FORMAT_FLAG_IS_SIGNED_INTEGER: u32 = 1 << 2;
const K_LINEAR_PCM_FORMAT_FLAG_IS_PACKED: u32 = 1 << 3;
const K_AUDIO_QUEUE_PROPERTY_CURRENT_DEVICE: u32 = fourcc(b"aqcd");

// 20 ms buffers at 16 kHz mono 16-bit PCM = 320 samples = 640 bytes -> 50 Hz meter updates and
// low first-sample latency. 4 queued buffers (~80 ms) absorb scheduling jitter without perceptible lag.
const AUDIO_QUEUE_BUFFER_COUNT: usize = 4;
const AUDIO_QUEUE_BUFFER_BYTES: u32 = ((SAMPLE_RATE / 50) as usize * BYTES_PER_SAMPLE) as u32;

#[repr(C)]
struct AudioObjectPropertyAddress {
    m_selector: u32,
    m_scope: u32,
    m_element: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct AudioBuffer {
    m_number_channels: u32,
    m_data_byte_size: u32,
    m_data: *mut c_void,
}

#[allow(dead_code)]
#[repr(C)]
struct AudioBufferList {
    m_number_buffers: u32,
    m_buffers: [AudioBuffer; 1],
}

#[repr(C)]
struct AudioStreamBasicDescription {
    m_sample_rate: f64,
    m_format_id: u32,
    m_format_flags: u32,
    m_bytes_per_packet: u32,
    m_frames_per_packet: u32,
    m_bytes_per_frame: u32,
    m_channels_per_frame: u32,
    m_bits_per_channel: u32,
    m_reserved: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct AudioQueueBuffer {
    m_audio_data_bytes_capacity: u32,
    m_audio_data: *mut c_void,
    m_audio_data_byte_size: u32,
    m_user_data: *mut c_void,
    m_packet_description_capacity: u32,
    m_packet_descriptions: *mut c_void,
    m_packet_description_count: u32,
}

type AudioQueueInputCallback = extern "C" fn(
    in_user_data: *mut c_void,
    in_aq: AudioQueueRef,
    in_buffer: *mut AudioQueueBuffer,
    in_start_time: *const c_void,
    in_num_packets: u32,
    in_packet_desc: *const c_void,
);

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: CFTypeRef);
    fn CFStringGetLength(the_string: CFStringRef) -> CFIndex;
    fn CFStringGetMaximumSizeForEncoding(length: CFIndex, encoding: CFStringEncoding) -> CFIndex;
    fn CFStringGetCString(
        the_string: CFStringRef,
        buffer: *mut c_char,
        buffer_size: CFIndex,
        encoding: CFStringEncoding,
    ) -> u8;
    fn CFStringCreateWithCString(
        alloc: CFAllocatorRef,
        c_str: *const c_char,
        encoding: CFStringEncoding,
    ) -> CFStringRef;
}

#[link(name = "CoreAudio", kind = "framework")]
extern "C" {
    fn AudioObjectGetPropertyDataSize(
        in_object_id: AudioObjectID,
        in_address: *const AudioObjectPropertyAddress,
        in_qualifier_data_size: u32,
        in_qualifier_data: *const c_void,
        out_data_size: *mut u32,
    ) -> OSStatus;

    fn AudioObjectGetPropertyData(
        in_object_id: AudioObjectID,
        in_address: *const AudioObjectPropertyAddress,
        in_qualifier_data_size: u32,
        in_qualifier_data: *const c_void,
        io_data_size: *mut u32,
        out_data: *mut c_void,
    ) -> OSStatus;
}

#[link(name = "AudioToolbox", kind = "framework")]
extern "C" {
    fn AudioQueueNewInput(
        in_format: *const AudioStreamBasicDescription,
        in_callback_proc: AudioQueueInputCallback,
        in_user_data: *mut c_void,
        in_callback_run_loop: *mut c_void,
        in_callback_run_loop_mode: CFStringRef,
        in_flags: u32,
        out_aq: *mut AudioQueueRef,
    ) -> OSStatus;

    fn AudioQueueSetProperty(
        in_aq: AudioQueueRef,
        in_id: u32,
        in_data: *const c_void,
        in_data_size: u32,
    ) -> OSStatus;

    fn AudioQueueAllocateBuffer(
        in_aq: AudioQueueRef,
        in_buffer_byte_size: u32,
        out_buffer: *mut *mut AudioQueueBuffer,
    ) -> OSStatus;

    fn AudioQueueEnqueueBuffer(
        in_aq: AudioQueueRef,
        in_buffer: *mut AudioQueueBuffer,
        in_num_packet_descs: u32,
        in_packet_descs: *const c_void,
    ) -> OSStatus;

    fn AudioQueueStart(in_aq: AudioQueueRef, in_start_time: *const c_void) -> OSStatus;
    fn AudioQueueStop(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
    fn AudioQueueDispose(in_aq: AudioQueueRef, in_immediate: u8) -> OSStatus;
}

#[link(name = "AVFoundation", kind = "framework")]
extern "C" {
    // Referencing AVMediaTypeAudio keeps AVFoundation linked so AVCaptureDevice is registered.
    static AVMediaTypeAudio: CFStringRef;
}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *mut c_void;
    fn sel_registerName(name: *const c_char) -> *mut c_void;
    fn objc_msgSend();
}

/// RAII wrapper ensuring owned `CFStringRef` values are always released.
struct CfOwned(CFTypeRef);

impl CfOwned {
    fn as_ptr(&self) -> CFTypeRef {
        self.0
    }
}

impl Drop for CfOwned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cfstring_to_rust(cf: CFStringRef) -> Option<String> {
    if cf.is_null() {
        return None;
    }
    unsafe {
        let len = CFStringGetLength(cf);
        let max_size = CFStringGetMaximumSizeForEncoding(len, K_CF_STRING_ENCODING_UTF8) + 1;
        if max_size <= 0 {
            return None;
        }
        let mut buf = vec![0u8; max_size as usize];
        let ok = CFStringGetCString(
            cf,
            buf.as_mut_ptr().cast::<c_char>(),
            max_size,
            K_CF_STRING_ENCODING_UTF8,
        );
        if ok == 0 {
            return None;
        }
        let cstr = CStr::from_ptr(buf.as_ptr().cast::<c_char>());
        Some(cstr.to_string_lossy().into_owned())
    }
}

fn rust_to_cfstring(value: &str) -> Result<CfOwned, String> {
    let cstr = CString::new(value).map_err(|_| "device identifier contains NUL byte".to_owned())?;
    let cf = unsafe { CFStringCreateWithCString(null(), cstr.as_ptr(), K_CF_STRING_ENCODING_UTF8) };
    if cf.is_null() {
        return Err("failed to allocate CoreFoundation string".to_owned());
    }
    Ok(CfOwned(cf))
}

fn format_os_status(status: OSStatus) -> String {
    let bytes = status.to_be_bytes();
    if bytes.iter().all(|b| (0x20..=0x7E).contains(b)) {
        if let Ok(code) = std::str::from_utf8(&bytes) {
            return format!("OSStatus {status} ('{code}')");
        }
    }
    format!("OSStatus {status}")
}

/// Checks macOS microphone TCC authorization (`[AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]`).
pub fn microphone_permission() -> &'static str {
    unsafe {
        let cls = objc_getClass(c"AVCaptureDevice".as_ptr());
        if cls.is_null() {
            return "unknown";
        }
        let sel = sel_registerName(c"authorizationStatusForMediaType:".as_ptr());
        if sel.is_null() {
            return "unknown";
        }
        let media_type = AVMediaTypeAudio;
        if media_type.is_null() {
            return "unknown";
        }
        // Cast objc_msgSend to its exact non-variadic signature for ARM64 + x86_64 ABI safety.
        type AuthStatusFn = extern "C" fn(*mut c_void, *mut c_void, CFStringRef) -> isize;
        let msg_send: AuthStatusFn =
            std::mem::transmute::<*const (), AuthStatusFn>(objc_msgSend as *const ());
        match msg_send(cls, sel, media_type) {
            0 => "not_determined",
            1 => "restricted",
            2 => "denied",
            3 => "authorized",
            _ => "unknown",
        }
    }
}

fn read_device_cfstring(device_id: AudioDeviceID, selector: u32) -> Option<String> {
    let address = AudioObjectPropertyAddress {
        m_selector: selector,
        m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut cf_ref: CFStringRef = null();
    let mut size = size_of::<CFStringRef>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            device_id,
            &address,
            0,
            null(),
            &mut size,
            (&mut cf_ref as *mut CFStringRef).cast::<c_void>(),
        )
    };
    if status != 0 || cf_ref.is_null() {
        return None;
    }
    let owned = CfOwned(cf_ref);
    cfstring_to_rust(owned.as_ptr())
}

fn input_channel_count(device_id: AudioDeviceID) -> u32 {
    let address = AudioObjectPropertyAddress {
        m_selector: K_AUDIO_DEVICE_PROPERTY_STREAM_CONFIGURATION,
        m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_INPUT,
        m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut size: u32 = 0;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(device_id, &address, 0, null(), &mut size)
    };
    if status != 0 || (size as usize) < size_of::<u32>() {
        return 0;
    }
    // Allocate 8-byte aligned storage matching AudioBufferList's C alignment on 64-bit macOS.
    let words = (size as usize).div_ceil(size_of::<u64>());
    let mut storage = vec![0u64; words];
    let mut actual_size = size;
    let status = unsafe {
        AudioObjectGetPropertyData(
            device_id,
            &address,
            0,
            null(),
            &mut actual_size,
            storage.as_mut_ptr().cast::<c_void>(),
        )
    };
    if status != 0 || (actual_size as usize) < size_of::<u32>() {
        return 0;
    }
    let base = storage.as_ptr().cast::<u8>();
    let num_buffers = unsafe { *(base.cast::<u32>()) } as usize;
    let buffers_offset = offset_of!(AudioBufferList, m_buffers);
    let max_fit = (actual_size as usize)
        .saturating_sub(buffers_offset)
        / size_of::<AudioBuffer>();
    let count = num_buffers.min(max_fit);
    let buffers_ptr = unsafe { base.add(buffers_offset).cast::<AudioBuffer>() };
    let mut channels = 0u32;
    for i in 0..count {
        let buf = unsafe { &*buffers_ptr.add(i) };
        channels = channels.saturating_add(buf.m_number_channels);
    }
    channels
}

fn default_input_device_id() -> Option<AudioDeviceID> {
    let address = AudioObjectPropertyAddress {
        m_selector: K_AUDIO_HARDWARE_PROPERTY_DEFAULT_INPUT_DEVICE,
        m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut device_id: AudioDeviceID = K_AUDIO_OBJECT_UNKNOWN;
    let mut size = size_of::<AudioDeviceID>() as u32;
    let status = unsafe {
        AudioObjectGetPropertyData(
            K_AUDIO_OBJECT_SYSTEM_OBJECT,
            &address,
            0,
            null(),
            &mut size,
            (&mut device_id as *mut AudioDeviceID).cast::<c_void>(),
        )
    };
    if status == 0 && device_id != K_AUDIO_OBJECT_UNKNOWN {
        Some(device_id)
    } else {
        None
    }
}

pub fn list_input_devices() -> Result<AudioDevicesReport, String> {
    let address = AudioObjectPropertyAddress {
        m_selector: K_AUDIO_HARDWARE_PROPERTY_DEVICES,
        m_scope: K_AUDIO_OBJECT_PROPERTY_SCOPE_GLOBAL,
        m_element: K_AUDIO_OBJECT_PROPERTY_ELEMENT_MAIN,
    };
    let mut size: u32 = 0;
    let status = unsafe {
        AudioObjectGetPropertyDataSize(K_AUDIO_OBJECT_SYSTEM_OBJECT, &address, 0, null(), &mut size)
    };
    if status != 0 {
        return Err(format!(
            "CoreAudio could not query audio devices ({})",
            format_os_status(status)
        ));
    }

    let count = (size as usize) / size_of::<AudioDeviceID>();
    let mut raw_ids = vec![0 as AudioDeviceID; count];
    if count > 0 {
        let status = unsafe {
            AudioObjectGetPropertyData(
                K_AUDIO_OBJECT_SYSTEM_OBJECT,
                &address,
                0,
                null(),
                &mut size,
                raw_ids.as_mut_ptr().cast::<c_void>(),
            )
        };
        if status != 0 {
            return Err(format!(
                "CoreAudio could not read audio device list ({})",
                format_os_status(status)
            ));
        }
    }

    let default_id = default_input_device_id()
        .and_then(|id| read_device_cfstring(id, K_AUDIO_DEVICE_PROPERTY_DEVICE_UID));

    let actual_count = ((size as usize) / size_of::<AudioDeviceID>()).min(raw_ids.len());
    let mut devices = Vec::new();
    for &dev_id in &raw_ids[..actual_count] {
        if input_channel_count(dev_id) == 0 {
            continue;
        }
        let Some(uid) = read_device_cfstring(dev_id, K_AUDIO_DEVICE_PROPERTY_DEVICE_UID) else {
            continue;
        };
        if uid.is_empty() {
            continue;
        }
        let label = read_device_cfstring(dev_id, K_AUDIO_OBJECT_PROPERTY_NAME)
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| uid.clone());
        devices.push(AudioInputDevice { id: uid, label });
    }

    Ok(AudioDevicesReport {
        default_id,
        devices,
        permission: Some(microphone_permission()),
    })
}

struct CallbackContext {
    tx: SyncSender<Vec<u8>>,
    stopping: Arc<AtomicBool>,
}

extern "C" fn audio_queue_input_callback(
    in_user_data: *mut c_void,
    in_aq: AudioQueueRef,
    in_buffer: *mut AudioQueueBuffer,
    _in_start_time: *const c_void,
    _in_num_packets: u32,
    _in_packet_desc: *const c_void,
) {
    if in_user_data.is_null() || in_buffer.is_null() {
        return;
    }
    let ctx = unsafe { &*(in_user_data as *const CallbackContext) };
    let buffer = unsafe { &*in_buffer };
    let byte_size = (buffer.m_audio_data_byte_size as usize)
        .min(buffer.m_audio_data_bytes_capacity as usize);
    if byte_size > 0 && !buffer.m_audio_data.is_null() {
        let bytes = unsafe { std::slice::from_raw_parts(buffer.m_audio_data as *const u8, byte_size) };
        // Non-blocking send keeps the CoreAudio real-time callback thread lock-free.
        let _ = ctx.tx.try_send(bytes.to_vec());
    }
    if !ctx.stopping.load(Ordering::Acquire) {
        unsafe {
            let _ = AudioQueueEnqueueBuffer(in_aq, in_buffer, 0, null());
        }
    }
}

/// Ensures `AudioQueueStop`, `AudioQueueDispose`, and `CallbackContext` deallocation always run in
/// strict order (stop -> dispose -> free context) on both normal exit and early errors.
struct QueueGuard {
    queue: AudioQueueRef,
    started: bool,
    ctx_ptr: *mut CallbackContext,
    stopping: Arc<AtomicBool>,
}

impl QueueGuard {
    fn stop_now(&mut self) {
        self.stopping.store(true, Ordering::Release);
        if self.started && !self.queue.is_null() {
            unsafe {
                let _ = AudioQueueStop(self.queue, 1);
            }
            self.started = false;
        }
    }
}

impl Drop for QueueGuard {
    fn drop(&mut self) {
        self.stop_now();
        if !self.queue.is_null() {
            unsafe {
                let _ = AudioQueueDispose(self.queue, 1);
            }
            self.queue = null_mut();
        }
        if !self.ctx_ptr.is_null() {
            unsafe {
                drop(Box::from_raw(self.ctx_ptr));
            }
            self.ctx_ptr = null_mut();
        }
    }
}

pub fn run_capture(
    device_uid: Option<&str>,
    stop: Arc<AtomicBool>,
    mut on_chunk: impl FnMut(&[u8]) -> Result<(), String>,
) -> Result<(), String> {
    let permission = microphone_permission();
    if matches!(permission, "denied" | "restricted") {
        return Err(
            "Microphone permission is denied on macOS. Allow Visual Studio Code under System Settings > Privacy & Security > Microphone, then try again."
                .to_owned(),
        );
    }

    let asbd = AudioStreamBasicDescription {
        m_sample_rate: f64::from(SAMPLE_RATE),
        m_format_id: K_AUDIO_FORMAT_LINEAR_PCM,
        m_format_flags: K_LINEAR_PCM_FORMAT_FLAG_IS_SIGNED_INTEGER
            | K_LINEAR_PCM_FORMAT_FLAG_IS_PACKED,
        m_bytes_per_packet: BYTES_PER_SAMPLE as u32,
        m_frames_per_packet: 1,
        m_bytes_per_frame: BYTES_PER_SAMPLE as u32,
        m_channels_per_frame: u32::from(CHANNELS),
        m_bits_per_channel: u32::from(BITS_PER_SAMPLE),
        m_reserved: 0,
    };

    // Up to ~5 seconds of buffered 20 ms chunks absorbs transient disk/stdout stalls.
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(256);
    let stopping = Arc::new(AtomicBool::new(false));
    let ctx_ptr = Box::into_raw(Box::new(CallbackContext {
        tx,
        stopping: Arc::clone(&stopping),
    }));

    let mut queue: AudioQueueRef = null_mut();
    let status = unsafe {
        AudioQueueNewInput(
            &asbd,
            audio_queue_input_callback,
            ctx_ptr.cast::<c_void>(),
            null_mut(),
            null(),
            0,
            &mut queue,
        )
    };
    if status != 0 || queue.is_null() {
        unsafe {
            drop(Box::from_raw(ctx_ptr));
        }
        return Err(format!(
            "CoreAudio could not create input queue ({})",
            format_os_status(status)
        ));
    }

    let mut guard = QueueGuard {
        queue,
        started: false,
        ctx_ptr,
        stopping,
    };

    if let Some(uid) = device_uid.filter(|u| !u.is_empty() && *u != "default") {
        let cf_uid = rust_to_cfstring(uid)?;
        let cf_ptr = cf_uid.as_ptr();
        let status = unsafe {
            AudioQueueSetProperty(
                guard.queue,
                K_AUDIO_QUEUE_PROPERTY_CURRENT_DEVICE,
                (&cf_ptr as *const CFStringRef).cast::<c_void>(),
                size_of::<CFStringRef>() as u32,
            )
        };
        if status != 0 {
            return Err(format!(
                "CoreAudio could not select microphone \"{uid}\" ({})",
                format_os_status(status)
            ));
        }
    }

    for _ in 0..AUDIO_QUEUE_BUFFER_COUNT {
        let mut buf: *mut AudioQueueBuffer = null_mut();
        let alloc_status =
            unsafe { AudioQueueAllocateBuffer(guard.queue, AUDIO_QUEUE_BUFFER_BYTES, &mut buf) };
        if alloc_status != 0 || buf.is_null() {
            return Err(format!(
                "CoreAudio could not allocate audio buffer ({})",
                format_os_status(alloc_status)
            ));
        }
        let enqueue_status = unsafe { AudioQueueEnqueueBuffer(guard.queue, buf, 0, null()) };
        if enqueue_status != 0 {
            return Err(format!(
                "CoreAudio could not enqueue audio buffer ({})",
                format_os_status(enqueue_status)
            ));
        }
    }

    let start_status = unsafe { AudioQueueStart(guard.queue, null()) };
    if start_status != 0 {
        let hint = if permission != "authorized" {
            " Check System Settings > Privacy & Security > Microphone for Visual Studio Code."
        } else {
            ""
        };
        return Err(format!(
            "CoreAudio could not start microphone capture ({}).{hint}",
            format_os_status(start_status)
        ));
    }
    guard.started = true;

    let mut loop_err: Option<String> = None;
    loop {
        if stop.load(Ordering::Acquire) || signal_stop_requested() {
            break;
        }
        match rx.recv_timeout(Duration::from_millis(25)) {
            Ok(chunk) => {
                if let Err(err) = on_chunk(&chunk) {
                    loop_err = Some(err);
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }

    // Stop CoreAudio synchronously first, then drain any trailing buffered speech (~20-40 ms).
    guard.stop_now();
    if loop_err.is_none() {
        while let Ok(chunk) = rx.try_recv() {
            if let Err(err) = on_chunk(&chunk) {
                loop_err = Some(err);
                break;
            }
        }
    }
    drop(guard);

    if let Some(err) = loop_err {
        return Err(err);
    }
    Ok(())
}
