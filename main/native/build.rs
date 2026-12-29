use resvg::{
  tiny_skia::{IntRect, Pixmap, Transform},
  usvg,
};
use std::{
  env, fs,
  path::{Path, PathBuf},
  process::Command,
};

fn optical_assets(out: &Path) {
  let source = fs::read(out.join("refraction.svg")).unwrap();
  let brand = fs::read(out.join("antigravity.svg")).unwrap();
  let kimi = fs::read(out.join("kimi.png")).unwrap();
  let noise = fs::read(out.join("grain.svg")).unwrap();
  let rail_mask = fs::read_to_string(out.join("rail-mask.txt")).unwrap();
  let cache = out.join("optics.inputs");
  let inputs = [
    source.as_slice(),
    noise.as_slice(),
    brand.as_slice(),
    kimi.as_slice(),
    rail_mask.as_bytes(),
    include_bytes!("build.rs"),
  ]
  .concat();
  if fs::read(&cache).ok().as_ref() == Some(&inputs)
    && ["rail-top", "rail", "bar", "grain", "antigravity", "kimi-padded"]
      .iter()
      .all(|name| out.join(format!("{name}.png")).is_file())
  {
    return;
  }
  let render = |bytes: &[u8], w: u32, h: u32, scale: f32, offset: f32| {
    let tree = usvg::Tree::from_data(bytes, &usvg::Options::default()).unwrap();
    let mut surface = Pixmap::new(w, h).unwrap();
    let transform = Transform::from_row(
      w as f32 / tree.size().width(),
      0.,
      0.,
      h as f32 * scale / tree.size().height(),
      0.,
      h as f32 * offset,
    );
    resvg::render(&tree, transform, &mut surface.as_mut());
    surface
  };
  // Repeat the original SVG on both sides of the tile. A one-texel gutter
  // prevents the GPU from sampling a neighboring sprite at fractional zoom.
  let noise = render(&noise, 96, 96, 1., 0.);
  let mut tile = Pixmap::new(386, 386).unwrap();
  // The CSS turbulence sample at (0, 0) corresponds to (1, 1) in resvg.
  // This offset cancels the one-pixel gutter on the top and left.
  for (index, pixel) in tile.pixels_mut().iter_mut().enumerate() {
    let x = (index % 386) % 96;
    let y = (index / 386) % 96;
    *pixel = noise.pixels()[y * 96 + x];
  }
  tile.save_png(out.join("grain.png")).unwrap();
  let logo = Pixmap::decode_png(&kimi).unwrap();
  let mut padded = Pixmap::new(34, 34).unwrap();
  padded.draw_pixmap(
    1,
    1,
    logo.as_ref(),
    &Default::default(),
    Transform::from_scale(32. / logo.width() as f32, 32. / logo.height() as f32),
    None,
  );
  padded.save_png(out.join("kimi-padded.png")).unwrap();
  render(&brand, 128, 128, 1., 0.).save_png(out.join("antigravity.png")).unwrap();
  // The bar samples the original glass at 69% of the height, scaled to 820%.
  render(&source, 2048, 92, 8.2, -7.2 * 0.69).save_png(out.join("bar.png")).unwrap();
  // The upper stop is the physical toolbar height, so leave the first
  // section unmasked until the window knows its height and zoom level.
  let stops = rail_mask.split_whitespace().map(|s| s.parse::<f32>().unwrap()).collect::<Vec<_>>();
  let cut = (1680. * stops[0]).round() as u32;
  let glass = render(&source, 960, 1680, 1., 0.);
  glass
    .clone_rect(IntRect::from_xywh(0, 0, 960, cut).unwrap())
    .unwrap()
    .save_png(out.join("rail-top.png"))
    .unwrap();
  let mut rail = glass.clone_rect(IntRect::from_xywh(0, cut as i32, 960, 1680 - cut).unwrap()).unwrap();
  for (row, pixels) in rail.data_mut().as_chunks_mut::<{ 960 * 4 }>().0.iter_mut().enumerate() {
    let y = (cut as f32 + row as f32 + 0.5) / 1680.;
    let mask = ((stops[2] - y) / (stops[2] - stops[1])).clamp(0., 1.);
    for v in pixels {
      *v = (*v as f32 * mask).round() as u8;
    }
  }
  rail.save_png(out.join("rail.png")).unwrap();
  fs::write(cache, inputs).unwrap();
}

fn resources(env_lines: &str) {
  if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
    return;
  }
  let property = |name: &str| {
    env_lines.lines().find_map(|s| s.strip_prefix(&format!("cargo:rustc-env={name}="))).unwrap()
  };
  let version = property("PRODUCT_VERSION");
  let product = property("PRODUCT_NAME");
  let packed =
    version.split(['.', '-']).take(3).fold(0u64, |acc, n| (acc << 16) | n.parse::<u16>().unwrap() as u64)
      << 16;
  println!("cargo:rerun-if-changed=../../assets/community-icon.ico");
  winresource::WindowsResource::new()
    .set_icon("../../assets/community-icon.ico")
    .set("FileDescription", product)
    .set("ProductName", product)
    .set("ProductVersion", version)
    .set("FileVersion", version)
    .set_version_info(winresource::VersionInfo::PRODUCTVERSION, packed)
    .set_version_info(winresource::VersionInfo::FILEVERSION, packed)
    .compile()
    .expect("compile Windows application resources");
}

fn main() {
  let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
  println!("cargo:rerun-if-env-changed=CHATGPT_DESKTOP_TARGET");
  let target = env::var("CHATGPT_DESKTOP_TARGET").expect("Pass --target to the native build");
  let output = Command::new("node")
    .current_dir("../..")
    .args(["scripts/native-assets.mjs", &format!("--target={target}")])
    .arg(&out)
    .output()
    .expect("Node is required to bundle shared application rules");
  assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
  let env_lines = String::from_utf8(output.stdout).unwrap();
  print!("{env_lines}");
  resources(&env_lines);
  optical_assets(&out);
  for (source, font) in [
    ("OpenAISans-Regular-DFZxHTKM.woff2", "regular.ttf"),
    ("OpenAISans-Medium-B7nJY_kG.woff2", "medium.ttf"),
  ] {
    let path = format!("../../renderer/src/assets/fonts/{source}");
    println!("cargo:rerun-if-changed={path}");
    let bytes = fs::read(path).unwrap();
    let data = woff2_patched::convert_woff2_to_ttf(&mut &bytes[..]).unwrap();
    fs::write(out.join(font), data).unwrap();
  }
}
