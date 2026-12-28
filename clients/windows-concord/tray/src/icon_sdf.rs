fn sd_rounded_box(px: f32, py: f32, bx: f32, by: f32, r: f32) -> f32 {
    let qx = px.abs() - bx + r;
    let qy = py.abs() - by + r;
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    let inside = qx.max(qy).min(0.0);
    outside + inside - r
}

fn sd_arc_c(px: f32, py: f32, radius: f32, half_gap_rad: f32, thickness: f32) -> f32 {
    // Symmetric around x-axis; gap faces right (+x) with angle in [-half_gap_rad, +half_gap_rad]
    let ay = py.abs();
    let angle = ay.atan2(px);
    if angle >= half_gap_rad {
        // On the arc body
        ((px * px + ay * ay).sqrt() - radius).abs() - thickness
    } else {
        // Distance to rounded cap endpoint at angle = half_gap_rad
        let ex = radius * half_gap_rad.cos();
        let ey = radius * half_gap_rad.sin();
        ((px - ex).powi(2) + (ay - ey).powi(2)).sqrt() - thickness
    }
}

/// Render the Concord tray/app icon as top-down RGBA8888 using analytical SDF supersampling.
pub fn render_rgba(size: u32, online: bool) -> Vec<u8> {
    let mut rgba = vec![0u8; (size * size * 4) as usize];

    // Warm Xuan-paper cream squircle (#FBF7EE) + Terracotta C (#C47152)
    // Offline: soft neutral paper (#ECEEF0) + muted slate (#8A94A0)
    let (bg_r, bg_g, bg_b) = if online {
        (251.0f32, 247.0f32, 238.0f32)
    } else {
        (236.0f32, 238.0f32, 240.0f32)
    };
    let (fg_r, fg_g, fg_b) = if online {
        (196.0f32, 113.0f32, 82.0f32)
    } else {
        (138.0f32, 148.0f32, 160.0f32)
    };

    let sub: u32 = if size >= 128 { 4 } else { 8 };
    let inv_total = 1.0 / ((sub * sub) as f32);
    let half_gap = 0.72f32; // ~41 deg half-opening for friendly chunky C

    for y in 0..size {
        for x in 0..size {
            let mut acc_r = 0.0f32;
            let mut acc_g = 0.0f32;
            let mut acc_b = 0.0f32;
            let mut acc_a = 0.0f32;

            for sy in 0..sub {
                for sx in 0..sub {
                    // Normalized coordinates in [-1, 1]
                    let u = ((x as f32 + (sx as f32 + 0.5) / sub as f32) / size as f32) * 2.0 - 1.0;
                    let v = ((y as f32 + (sy as f32 + 0.5) / sub as f32) / size as f32) * 2.0 - 1.0;

                    // Warm cream rounded square (squircle-like large corner radius), zero black bg
                    if sd_rounded_box(u, v, 0.94, 0.94, 0.42) <= 0.0 {
                        // Chunky rounded-cap terracotta C centered slightly left for visual balance
                        if sd_arc_c(u + 0.04, v, 0.44, half_gap, 0.19) <= 0.0 {
                            acc_r += fg_r;
                            acc_g += fg_g;
                            acc_b += fg_b;
                        } else {
                            acc_r += bg_r;
                            acc_g += bg_g;
                            acc_b += bg_b;
                        }
                        acc_a += 1.0;
                    }
                }
            }

            let alpha = acc_a * inv_total;
            let idx = ((y * size + x) * 4) as usize;
            if alpha > 0.0 {
                let norm = 1.0 / acc_a;
                rgba[idx] = (acc_r * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 1] = (acc_g * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 2] = (acc_b * norm).round().clamp(0.0, 255.0) as u8;
                rgba[idx + 3] = (alpha * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }

    rgba
}
