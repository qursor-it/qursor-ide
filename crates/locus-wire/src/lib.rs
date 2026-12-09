//! The wire format between a host's core and Locus, the phone app (F52,
//! ADR-0139, ADR-0140). Pure: no sockets, no files, no clock. The core and the
//! app both depend on it, so the two sides cannot drift.

pub mod codec;
pub mod noise;
pub mod offer;
pub mod proof;
pub mod scopes;

/// The curve crate, for the app and the tests that hold a device key.
pub use p256;
/// The Noise crate, for the side that holds the session.
pub use snow;
