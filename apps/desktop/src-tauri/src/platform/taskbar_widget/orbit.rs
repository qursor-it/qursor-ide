//! Adaptive taskbar rings (F34). All drawing coordinates are device pixels.
use super::*;
use std::f32::consts::TAU;
use tiny_skia::{LineCap, Stroke};

fn density(cfg: &WidgetConfig, width: f32, cols: usize, px: f32) -> Density {
	let room = width * BASE_FONT / px;
	let cell = room / cols as f32;
	match cfg.density {
		Density::Micro => Density::Micro,
		_ if room < 150.0 || cell < 72.0 => Density::Micro,
		Density::Mini => Density::Mini,
		_ if room < 280.0 || cell < 140.0 => Density::Mini,
		Density::Compact => Density::Compact,
		_ if room < 540.0 || cell < 270.0 => Density::Compact,
		_ => Density::Extended,
	}
}

fn ring(
	pm: &mut Pixmap,
	center: (f32, f32),
	diameter: f32,
	pct: Option<f64>,
	ink: &Ink,
	alpha: f32,
) {
	let (x, y) = center;
	let stroke = Stroke {
		width: (diameter * 0.14).max(1.0),
		line_cap: LineCap::Round,
		..Default::default()
	};
	let r = (diameter - stroke.width) / 2.0;
	let mut paint = Paint::default();
	paint.set_color(rgba(ink.text, alpha * 0.20));
	let Some(circle) = PathBuilder::from_circle(x, y, r) else { return };
	pm.stroke_path(&circle, &paint, &stroke, Transform::identity(), None);
	let Some(p) = pct.map(sane).filter(|p| *p > 0.0) else { return };
	let color = match band(p, ink.thresholds) {
		Band::Normal => ink.normal.unwrap_or(ink.text),
		Band::Warn => ink.warn,
		Band::Critical => ink.critical,
	};
	paint.set_color(rgba(color, alpha));
	let mut path = PathBuilder::new();
	path.move_to(x, y - r);
	let steps = (p * 0.64).ceil() as usize;
	for i in 1..=steps {
		let a = TAU * (p as f32 / 100.0) * i as f32 / steps as f32;
		path.line_to(x + r * a.sin(), y - r * a.cos());
	}
	if let Some(path) = path.finish() {
		pm.stroke_path(&path, &paint, &stroke, Transform::identity(), None);
	}
}

pub(super) fn draw(
	rows: &[WidgetRow],
	font: &Font,
	scale: f32,
	ink: &Ink,
	cfg: &WidgetConfig,
	max_h: f32,
) -> Pixmap {
	let width = effective_width(font, cfg);
	let count = rows.len().max(1);
	let lines = if cfg.layout == Layout::Inline { 1 } else { count.min(2) };
	let cols = count.div_ceil(lines);
	let logical_px = cfg.font_px.min(max_h / lines as f32 * BASE_FONT / 18.0).max(1.0);
	let mode = density(cfg, width, cols, logical_px);
	let micro = mode == Density::Micro;
	let lines = if micro { 1 } else { lines };
	let cols = count.div_ceil(lines);
	let w = (width * scale).round().max(1.0) as u32;
	let cell = w as f32 / cols as f32;
	let row_h = if micro { (cfg.font_px * 2.7).min(max_h) } else { row_height(logical_px) };
	let h = (row_h * scale).round().min((max_h * scale / lines as f32).floor()).max(1.0);
	let mut pm = Pixmap::new(w, h as u32 * lines as u32).expect("positive Orbit dimensions");
	if cfg.background_opacity > 0.0 {
		fill_rounded(&mut pm, 4.0 * scale, rgba(ink.text.map(|v| 255 - v), cfg.background_opacity));
	}
	let show = &cfg.show;
	let weekly = show.weekly_bar || show.weekly_percent;
	let dual = weekly && (show.five_hour_bar || show.five_hour_percent);
	let px = if micro {
		(h.min(cell) * if dual { 0.29 } else { 0.43 }).min(cfg.font_px * scale)
	} else {
		logical_px * scale
	};
	let unit = px / BASE_FONT;
	for (i, row) in rows.iter().enumerate() {
		let alpha = if row.stale { STALE_ALPHA } else { 1.0 };
		let y = (i % lines) as f32 * h + h / 2.0;
		let baseline = (y + px * 0.36).round();
		let left = (i / lines) as f32 * cell;
		let letter = row.agent.letter().to_string();

		if micro {
			let x = left + cell / 2.0;
			let diameter = cell.min(h) * 0.94;
			ring(
				&mut pm,
				(x, y),
				diameter,
				if weekly && !dual { row.weekly } else { row.five_hour },
				ink,
				alpha,
			);
			if dual {
				ring(&mut pm, (x, y), diameter * 0.61, row.weekly, ink, alpha);
			}
			draw_text(
				&mut pm,
				font,
				px,
				&letter,
				(x - advance(font, &letter, px) / 2.0).round(),
				baseline,
				ink.text,
				alpha,
			);
			continue;
		}
		let extended = mode == Density::Extended;
		let room = cell / unit;
		let short = mode == Density::Mini || (mode == Density::Compact && weekly && room < 161.);
		let name = match mode {
			_ if short => letter,

			Density::Compact if row.agent == Agent::Antigravity => "Antigrav".into(),
			_ => row.agent.name().into(),
		};
		let week_pct = show.weekly_percent && (extended || room >= 117.);
		let week_ring = show.weekly_bar || weekly && !week_pct;
		let paired = !extended && show.five_hour_bar && week_ring;

		let mut parts = vec![(
			name,
			match mode {
				_ if short => 14.,
				Density::Extended => 65.,
				Density::Compact => 58.,
				_ => 14.,
			},
			false,
		)];
		if show.five_hour_bar {
			parts.push((String::new(), 18., false));
		}
		if show.five_hour_percent {
			parts.push((pct_label(row.five_hour, ""), 33., false));
		}
		if mode != Density::Mini && show.five_hour_reset && (extended || !weekly || room >= 187.) {
			let reset = row.five_hour_reset_min.map(countdown).unwrap_or_default();
			let reset = if extended {
				reset
			} else {
				reset.split_whitespace().next().unwrap_or_default().into()
			};
			parts.push((reset, if extended { 49. } else { 26. }, true));
		}
		{
			if week_ring && !paired {
				parts.push((String::new(), 18., false));
			}
			if week_pct {
				parts.push((pct_label(row.weekly, "7d "), 46., false));
			}
			if extended && show.weekly_reset {
				parts.push((row.weekly_reset_min.map(countdown).unwrap_or_default(), 40., true));
			}
		}
		let used = parts.iter().map(|(_, width, _)| width).sum::<f32>() * unit;
		let mut x = left + ((cell - used) / 2.).max(3. * unit);
		let mut first_ring = show.five_hour_bar;
		for (text, space, dim) in parts {
			if text.is_empty() && !dim {
				let pct = if first_ring { row.five_hour } else { row.weekly };
				first_ring = false;
				let center = (x + 7. * unit, y);
				ring(&mut pm, center, 14. * unit, pct, ink, alpha);
				if paired {
					ring(&mut pm, center, 8.5 * unit, row.weekly, ink, alpha);
				}
			} else {
				draw_text(
					&mut pm,
					font,
					px,
					&text,
					x.round(),
					baseline,
					ink.text,
					if dim { alpha * COUNTDOWN_ALPHA } else { alpha },
				);
			}
			x += space * unit;
		}
	}
	pm
}

#[cfg(test)]
mod tests {
	use super::*;
	#[test]
	fn adaptive_breakpoints() {
		let mut cfg = WidgetConfig::default();
		for (width, want) in [
			(149., Density::Micro),
			(150., Density::Mini),
			(279., Density::Mini),
			(280., Density::Compact),
			(539., Density::Compact),
			(540., Density::Extended),
		] {
			assert_eq!(density(&cfg, width, 2, 11.), want);
		}
		cfg.density = Density::Mini;
		assert_eq!(density(&cfg, 600., 2, 11.), Density::Mini);
		assert_eq!(density(&cfg, 150., 4, 11.), Density::Micro);
	}
}
