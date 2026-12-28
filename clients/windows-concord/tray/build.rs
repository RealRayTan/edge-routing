#[path = "src/icon_sdf.rs"]
mod icon_sdf;

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn encode_dib_icon_entry(size: u32, rgba: &[u8]) -> Vec<u8> {
    let and_row_bytes = ((size + 31) / 32) * 4;
    let xor_size = size * size * 4;
    let and_size = and_row_bytes * size;
    let mut buf = Vec::with_capacity((40 + xor_size + and_size) as usize);

    // BITMAPINFOHEADER (40 bytes)
    buf.extend_from_slice(&40u32.to_le_bytes()); // biSize
    buf.extend_from_slice(&(size as i32).to_le_bytes()); // biWidth
    buf.extend_from_slice(&((size * 2) as i32).to_le_bytes()); // biHeight (XOR + AND)
    buf.extend_from_slice(&1u16.to_le_bytes()); // biPlanes
    buf.extend_from_slice(&32u16.to_le_bytes()); // biBitCount
    buf.extend_from_slice(&0u32.to_le_bytes()); // biCompression (BI_RGB)
    buf.extend_from_slice(&(xor_size + and_size).to_le_bytes()); // biSizeImage
    buf.extend_from_slice(&0i32.to_le_bytes()); // biXPelsPerMeter
    buf.extend_from_slice(&0i32.to_le_bytes()); // biYPelsPerMeter
    buf.extend_from_slice(&0u32.to_le_bytes()); // biClrUsed
    buf.extend_from_slice(&0u32.to_le_bytes()); // biClrImportant

    // XOR mask: bottom-up BGRA
    for y in (0..size).rev() {
        for x in 0..size {
            let idx = ((y * size + x) * 4) as usize;
            buf.push(rgba[idx + 2]); // B
            buf.push(rgba[idx + 1]); // G
            buf.push(rgba[idx]); // R
            buf.push(rgba[idx + 3]); // A
        }
    }

    // AND mask: bottom-up 1bpp, DWORD-aligned per row (1 = transparent, 0 = opaque)
    let mut row = vec![0u8; and_row_bytes as usize];
    for y in (0..size).rev() {
        row.fill(0);
        for x in 0..size {
            let idx = ((y * size + x) * 4) as usize;
            if rgba[idx + 3] == 0 {
                row[(x / 8) as usize] |= 0x80 >> (x % 8);
            }
        }
        buf.extend_from_slice(&row);
    }

    buf
}

fn encode_png_icon_entry(size: u32, rgba: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, size, size);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().expect("write png header");
        writer.write_image_data(rgba).expect("write png image data");
    }
    out
}

fn build_ico() -> Vec<u8> {
    // DIB entries for small/medium sizes + PNG entry for 256px (standard Windows Vista/10/11 ICO)
    let sizes: &[(u32, bool)] = &[
        (16, false),
        (24, false),
        (32, false),
        (48, false),
        (64, false),
        (256, true),
    ];

    let payloads: Vec<(u32, Vec<u8>)> = sizes
        .iter()
        .map(|&(size, use_png)| {
            let rgba = icon_sdf::render_rgba(size, true);
            let data = if use_png {
                encode_png_icon_entry(size, &rgba)
            } else {
                encode_dib_icon_entry(size, &rgba)
            };
            (size, data)
        })
        .collect();

    let count = payloads.len() as u16;
    let header_size = 6usize + payloads.len() * 16;
    let total_size = header_size + payloads.iter().map(|(_, d)| d.len()).sum::<usize>();
    let mut ico = Vec::with_capacity(total_size);

    // ICONDIR (6 bytes)
    ico.extend_from_slice(&0u16.to_le_bytes()); // idReserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // idType = 1 (ICO)
    ico.extend_from_slice(&count.to_le_bytes()); // idCount

    // ICONDIRENTRY table
    let mut offset = header_size as u32;
    for (size, data) in &payloads {
        let dim = if *size >= 256 { 0u8 } else { *size as u8 };
        ico.push(dim); // bWidth
        ico.push(dim); // bHeight
        ico.push(0); // bColorCount
        ico.push(0); // bReserved
        ico.extend_from_slice(&1u16.to_le_bytes()); // wPlanes
        ico.extend_from_slice(&32u16.to_le_bytes()); // wBitCount
        ico.extend_from_slice(&(data.len() as u32).to_le_bytes()); // dwBytesInRes
        ico.extend_from_slice(&offset.to_le_bytes()); // dwImageOffset
        offset += data.len() as u32;
    }

    for (_, data) in payloads {
        ico.extend_from_slice(&data);
    }

    ico
}

fn compile_resource_gnu(out_dir: &Path) -> Option<PathBuf> {
    let obj_path = out_dir.join("concord_icon.res.o");
    for tool in ["windres", "x86_64-w64-mingw32-windres", "llvm-windres"] {
        if let Ok(status) = Command::new(tool)
            .current_dir(out_dir)
            .args(["-i", "concord_icon.rc", "-o", "concord_icon.res.o", "-O", "coff"])
            .status()
        {
            if status.success() && obj_path.exists() {
                return Some(obj_path);
            }
        }
    }
    None
}

fn compile_resource_msvc(out_dir: &Path) -> Option<PathBuf> {
    let res_path = out_dir.join("concord_icon.res");
    for tool in ["rc.exe", "llvm-rc"] {
        if let Ok(status) = Command::new(tool)
            .current_dir(out_dir)
            .args(["/nologo", "/fo", "concord_icon.res", "concord_icon.rc"])
            .status()
        {
            if status.success() && res_path.exists() {
                return Some(res_path);
            }
        }
    }
    None
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=src/icon_sdf.rs");

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    fs::write(out_dir.join("concord.ico"), build_ico()).expect("write concord.ico");
    fs::write(out_dir.join("concord_icon.rc"), "1 ICON \"concord.ico\"\n")
        .expect("write concord_icon.rc");

    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let linked = if target_env == "msvc" {
        compile_resource_msvc(&out_dir)
    } else {
        compile_resource_gnu(&out_dir)
    };

    if let Some(res_file) = linked {
        println!(
            "cargo:rustc-link-arg-bin=concord-tray={}",
            res_file.display()
        );
    } else {
        println!(
            "cargo:warning=Resource compiler not found for target_env={target_env}; concord-tray.exe will use the default Windows app icon."
        );
    }
}
