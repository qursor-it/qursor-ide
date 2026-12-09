//! What a paired device may do (ADR-0139 §2). Stored as a list of names; held
//! as a bit set so the device's scopes and the host's cap intersect in one `&`.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Scope {
	Read,
	Answer,
	Input,
	Lifecycle,
	DeviceSelf,
}

const ALL: [Scope; 5] =
	[Scope::Read, Scope::Answer, Scope::Input, Scope::Lifecycle, Scope::DeviceSelf];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Scopes(u8);

impl Scopes {
	pub const NONE: Scopes = Scopes(0);

	fn bit(s: Scope) -> u8 {
		1 << (s as u8)
	}

	pub fn of(list: &[Scope]) -> Scopes {
		Scopes(list.iter().fold(0, |b, s| b | Self::bit(*s)))
	}

	/// "Watch and answer": read, answer, device-self.
	pub fn watch_and_answer() -> Scopes {
		Self::of(&[Scope::Read, Scope::Answer, Scope::DeviceSelf])
	}

	/// "Full control": every scope.
	pub fn full_control() -> Scopes {
		Self::of(&ALL)
	}

	pub fn has(self, s: Scope) -> bool {
		self.0 & Self::bit(s) != 0
	}

	/// The scopes a device has under a host's cap.
	pub fn capped(self, cap: Scopes) -> Scopes {
		Scopes(self.0 & cap.0)
	}

	pub fn list(self) -> Vec<Scope> {
		ALL.into_iter().filter(|s| self.has(*s)).collect()
	}
}

impl Serialize for Scopes {
	fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
		self.list().serialize(s)
	}
}

/// Names this version does not know grant nothing and are dropped, so an older
/// phone still reads a newer host's list.
impl<'de> Deserialize<'de> for Scopes {
	fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
		let names = Vec::<serde_json::Value>::deserialize(d)?;
		let known: Vec<Scope> =
			names.into_iter().filter_map(|n| serde_json::from_value(n).ok()).collect();
		Ok(Scopes::of(&known))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_cap_keeps_only_the_scopes_both_allow() {
		let cap = Scopes::of(&[Scope::Read, Scope::Answer]);
		let got = Scopes::full_control().capped(cap);
		assert_eq!(got.list(), vec![Scope::Read, Scope::Answer]);
		assert!(!got.has(Scope::Input));
	}

	#[test]
	fn scopes_are_stored_as_names() {
		let json = serde_json::to_string(&Scopes::watch_and_answer()).unwrap();
		assert_eq!(json, r#"["read","answer","device-self"]"#);
		assert_eq!(serde_json::from_str::<Scopes>(&json).unwrap(), Scopes::watch_and_answer());
		assert_eq!(
			serde_json::from_str::<Scopes>(r#"["read","root"]"#).unwrap(),
			Scopes::of(&[Scope::Read])
		);
	}
}
