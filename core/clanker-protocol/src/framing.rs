use std::io::{self, BufRead, Write};

use serde::{de::DeserializeOwned, Serialize};
use thiserror::Error;

use crate::MAX_FRAME_BYTES;

#[derive(Debug, Error)]
pub enum FramingError {
    #[error("NDJSON line exceeds maximum frame size of {max} bytes")]
    LineTooLarge { max: usize },
    #[error("NDJSON line contains invalid UTF-8: {0}")]
    InvalidUtf8(#[from] std::string::FromUtf8Error),
    #[error("NDJSON serialization/deserialization failed: {0}")]
    Json(#[from] serde_json::Error),
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),
}

/// Length- and newline-safe incremental NDJSON byte framer.
///
/// Buffers raw bytes until `\n` so multi-byte UTF-8 sequences split across
/// arbitrary read chunks never fail decoding, strips `\r\n` (CRLF), and enforces
/// a strict upper bound (default 16 MiB) while recovering cleanly on the next
/// newline if an oversized line is encountered.
#[derive(Debug, Clone)]
pub struct NdjsonFramer {
    buf: Vec<u8>,
    max_line_bytes: usize,
    discarding_oversized: bool,
}

impl Default for NdjsonFramer {
    fn default() -> Self {
        Self::new(MAX_FRAME_BYTES)
    }
}

impl NdjsonFramer {
    pub fn new(max_line_bytes: usize) -> Self {
        Self {
            buf: Vec::new(),
            max_line_bytes,
            discarding_oversized: false,
        }
    }

    pub fn max_line_bytes(&self) -> usize {
        self.max_line_bytes
    }

    /// Feeds arbitrary bytes (including partial multi-byte UTF-8 sequences) and
    /// returns every complete line (or per-line framing error) found in order.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Result<String, FramingError>> {
        let mut out = Vec::new();
        let mut rest = chunk;

        while !rest.is_empty() {
            if self.discarding_oversized {
                if let Some(pos) = rest.iter().position(|&b| b == b'\n') {
                    self.discarding_oversized = false;
                    rest = &rest[pos + 1..];
                } else {
                    break;
                }
                continue;
            }

            if let Some(pos) = rest.iter().position(|&b| b == b'\n') {
                let line_part = &rest[..pos];
                let total_len = self.buf.len().saturating_add(line_part.len());
                let effective_len = if line_part.last() == Some(&b'\r')
                    || (line_part.is_empty() && self.buf.last() == Some(&b'\r'))
                {
                    total_len.saturating_sub(1)
                } else {
                    total_len
                };

                if effective_len > self.max_line_bytes {
                    self.buf.clear();
                    out.push(Err(FramingError::LineTooLarge {
                        max: self.max_line_bytes,
                    }));
                } else {
                    self.buf.extend_from_slice(line_part);
                    if self.buf.last() == Some(&b'\r') {
                        self.buf.pop();
                    }
                    let raw = std::mem::take(&mut self.buf);
                    out.push(String::from_utf8(raw).map_err(FramingError::InvalidUtf8));
                }
                rest = &rest[pos + 1..];
            } else {
                if self.buf.len().saturating_add(rest.len()) > self.max_line_bytes.saturating_add(1)
                {
                    self.buf.clear();
                    self.discarding_oversized = true;
                    out.push(Err(FramingError::LineTooLarge {
                        max: self.max_line_bytes,
                    }));
                    break;
                }
                self.buf.extend_from_slice(rest);
                break;
            }
        }

        out
    }

    /// Flushes any trailing unterminated line at EOF.
    pub fn finish(&mut self) -> Option<Result<String, FramingError>> {
        if self.discarding_oversized {
            self.discarding_oversized = false;
            self.buf.clear();
            return None;
        }
        if self.buf.is_empty() {
            return None;
        }
        if self.buf.last() == Some(&b'\r') {
            self.buf.pop();
        }
        if self.buf.len() > self.max_line_bytes {
            self.buf.clear();
            return Some(Err(FramingError::LineTooLarge {
                max: self.max_line_bytes,
            }));
        }
        let raw = std::mem::take(&mut self.buf);
        Some(String::from_utf8(raw).map_err(FramingError::InvalidUtf8))
    }
}

/// Streaming NDJSON reader with a strict per-line byte bound.
pub struct NdjsonReader<R> {
    reader: R,
    max_line_bytes: usize,
    raw: Vec<u8>,
}

impl<R: BufRead> NdjsonReader<R> {
    pub fn new(reader: R) -> Self {
        Self::with_max_bytes(reader, MAX_FRAME_BYTES)
    }

    pub fn with_max_bytes(reader: R, max_line_bytes: usize) -> Self {
        Self {
            reader,
            max_line_bytes,
            raw: Vec::new(),
        }
    }

    /// Reads the next non-empty line, returning `Ok(None)` on clean EOF.
    pub fn read_line(&mut self) -> Result<Option<String>, FramingError> {
        loop {
            self.raw.clear();
            let mut saw_any = false;
            let mut saw_newline = false;
            let mut oversized = false;

            loop {
                let available = self.reader.fill_buf()?;
                if available.is_empty() {
                    if !saw_any {
                        return Ok(None);
                    }
                    break;
                }
                if let Some(nl) = available.iter().position(|&b| b == b'\n') {
                    let take = nl + 1;
                    saw_newline = true;
                    if !oversized {
                        let content = &available[..nl];
                        let next_len = self.raw.len().saturating_add(content.len());
                        let effective = if content.last() == Some(&b'\r')
                            || (content.is_empty() && self.raw.last() == Some(&b'\r'))
                        {
                            next_len.saturating_sub(1)
                        } else {
                            next_len
                        };
                        if effective > self.max_line_bytes {
                            oversized = true;
                            self.raw.clear();
                        } else {
                            self.raw.extend_from_slice(content);
                            if self.raw.last() == Some(&b'\r') {
                                self.raw.pop();
                            }
                        }
                    }
                    self.reader.consume(take);
                    break;
                } else {
                    let len = available.len();
                    if !oversized {
                        if self.raw.len().saturating_add(len)
                            > self.max_line_bytes.saturating_add(1)
                        {
                            oversized = true;
                            self.raw.clear();
                        } else {
                            self.raw.extend_from_slice(available);
                        }
                    }
                    saw_any = true;
                    self.reader.consume(len);
                }
            }

            if oversized {
                return Err(FramingError::LineTooLarge {
                    max: self.max_line_bytes,
                });
            }
            if !saw_newline && self.raw.last() == Some(&b'\r') {
                self.raw.pop();
            }
            if self.raw.len() > self.max_line_bytes {
                return Err(FramingError::LineTooLarge {
                    max: self.max_line_bytes,
                });
            }
            let line = String::from_utf8(std::mem::take(&mut self.raw))?;
            if line.trim().is_empty() {
                continue;
            }
            return Ok(Some(line));
        }
    }

    pub fn read_frame<T: DeserializeOwned>(&mut self) -> Result<Option<T>, FramingError> {
        match self.read_line()? {
            Some(line) => Ok(Some(serde_json::from_str(&line)?)),
            None => Ok(None),
        }
    }
}

/// Streaming NDJSON writer that encodes one single-line UTF-8 JSON frame terminated with `\n`.
pub struct NdjsonWriter<W> {
    writer: W,
    max_line_bytes: usize,
}

impl<W: Write> NdjsonWriter<W> {
    pub fn new(writer: W) -> Self {
        Self::with_max_bytes(writer, MAX_FRAME_BYTES)
    }

    pub fn with_max_bytes(writer: W, max_line_bytes: usize) -> Self {
        Self {
            writer,
            max_line_bytes,
        }
    }

    pub fn write_frame<T: Serialize>(&mut self, frame: &T) -> Result<(), FramingError> {
        let mut bytes = serde_json::to_vec(frame)?;
        if bytes.len() > self.max_line_bytes {
            return Err(FramingError::LineTooLarge {
                max: self.max_line_bytes,
            });
        }
        bytes.push(b'\n');
        self.writer.write_all(&bytes)?;
        self.writer.flush()?;
        Ok(())
    }

    pub fn into_inner(self) -> W {
        self.writer
    }
}
