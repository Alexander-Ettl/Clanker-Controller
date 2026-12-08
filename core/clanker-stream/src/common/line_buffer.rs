use clanker_protocol::{FramingError, NdjsonFramer, MAX_FRAME_BYTES};

/// Incremental line buffer for child stdout/stderr pipes, backed by `clanker_protocol::NdjsonFramer`.
#[derive(Debug, Clone)]
pub struct LineBuffer {
    framer: NdjsonFramer,
}

impl Default for LineBuffer {
    fn default() -> Self {
        Self::new(MAX_FRAME_BYTES)
    }
}

impl LineBuffer {
    pub fn new(max_line_bytes: usize) -> Self {
        Self {
            framer: NdjsonFramer::new(max_line_bytes),
        }
    }

    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<String, FramingError>> {
        self.framer.push(chunk)
    }

    pub fn finish(&mut self) -> Option<Result<String, FramingError>> {
        self.framer.finish()
    }
}
