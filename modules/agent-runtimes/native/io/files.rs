use super::*;
use notify::{RecursiveMode, Watcher};
use std::{
  fs::{self, File, OpenOptions},
  io::{self, BufRead, BufReader, Read, Write},
  path::{Component, Path},
  time::{SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub(super) struct Files {
  open: HashMap<u64, File>,
  lines: HashMap<u64, BufReader<File>>,
  watches: HashMap<u64, notify::RecommendedWatcher>,
}

fn tidy(path: &Path) -> PathBuf {
  let mut out = PathBuf::new();
  for part in path.components() {
    match part {
      Component::ParentDir if out.file_name().is_some() => {
        out.pop();
      }
      Component::ParentDir if out.has_root() => {}
      Component::CurDir => {}
      _ => out.push(part),
    }
  }
  if out.as_os_str().is_empty() {
    out.push(".");
  }
  out
}
fn relative(base: &Path, dest: &Path) -> PathBuf {
  let mut left = base.components();
  let mut right = dest.components();
  let mut path = PathBuf::new();
  while let (Some(a), Some(b)) = (left.clone().next(), right.clone().next()) {
    if !agent_host::same(a.as_os_str(), b.as_os_str()) {
      break;
    }
    left.next();
    right.next();
  }
  if left.as_path().has_root() || right.as_path().has_root() {
    return dest.to_owned();
  }
  for _ in left {
    path.push("..");
  }
  path.extend(right);
  path
}
fn paths(op: &str, args: &Value, env: &Environment) -> Result<Value> {
  let first = Path::new(text(&args[0])?);
  let absolute = |p: &Path| tidy(&env.cwd.join(p));
  Ok(match op {
    "path.relative" => json!(relative(&absolute(first), &absolute(Path::new(text(&args[1])?)))),
    "path.dirname" => {
      json!(first.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| if first.has_root() {
        first
      } else {
        Path::new(".")
      }))
    }
    "path.extname" => {
      json!(first.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default())
    }
    "path.basename" => json!(first.file_name().map(|s| s.to_string_lossy()).unwrap_or_default()),
    "path.isAbsolute" => json!(first.is_absolute()),
    "path.normalize" => json!(tidy(first)),
    "path.join" | "path.resolve" => {
      let mut path = if op == "path.resolve" { env.cwd.clone() } else { PathBuf::new() };
      for (index, part) in args.as_array().context("Expected path components")?.iter().enumerate() {
        let s = text(part)?;
        if op == "path.join" && index != 0 {
          // Joining a later root must never discard the containing directory.
          let trimmed = s.trim_start_matches(std::path::is_separator);
          ensure!(
            !Path::new(trimmed).components().any(|c| matches!(c, Component::Prefix(_))),
            "Unexpected drive prefix"
          );
          if !trimmed.is_empty() {
            path.push(trimmed);
          }
        } else {
          path.push(s);
        }
      }
      json!(tidy(&path))
    }
    _ => bail!("Unknown path operation"),
  })
}
fn stamp(time: io::Result<SystemTime>) -> f64 {
  time.ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default().as_secs_f64() * 1000.
}
fn attrs(stat: &fs::Metadata, identity: crate::agent_runtimes::FileIdentity) -> Value {
  json!({"size":stat.len(),"nlink":identity.links,"dev":identity.dev,"ino":identity.ino,
    "file":stat.is_file(),"dir":stat.is_dir(),"link":stat.is_symlink(),
    "mtimeMs":stamp(stat.modified()),"ctimeMs":identity.ctime_ms.unwrap_or_else(||stamp(stat.modified())),"birthtimeMs":stamp(stat.created())})
}
fn open(path: &Path, flags: &str, mode: Option<u32>) -> Result<File> {
  let mut options = OpenOptions::new();
  match flags {
    "wx" => {
      options.create_new(true).write(true);
    }
    "w" => {
      options.create(true).write(true);
    }
    "a" => {
      options.create(true).append(true);
    }
    "a+" => {
      options.create(true).read(true).append(true);
    }
    _ => bail!("Unsupported file mode"),
  }
  let file = agent_host::open(path, &mut options, mode)?;
  ensure!(
    file.metadata()?.is_file() && agent_host::file_identity(&file)?.links == 1,
    "Expected a regular file without hard links"
  );
  if flags == "w" {
    file.set_len(0)?;
  }
  Ok(file)
}
#[cfg(test)]
#[test]
fn transcript_identity_tracks_replacements_and_protects_linked_files() -> Result<()> {
  let root = tempfile::tempdir()?;
  let path = root.path().join("session.jsonl");
  let link = root.path().join("alias.jsonl");
  fs::write(&path, "one")?;
  let first = File::open(&path)?;
  let before = agent_host::file_identity(&first)?;
  let identity = || agent_host::path_identity(&path, true, &fs::metadata(&path)?);
  assert_eq!(identity()?.ino, before.ino);
  assert!(before.ctime_ms.is_some_and(|t| t > 0.));
  fs::hard_link(&path, &link)?;
  assert_eq!(identity()?.links, 2);
  assert!(open(&path, "w", None).is_err());
  assert_eq!(fs::read(&link)?, b"one");
  fs::remove_file(&path)?;
  fs::write(&path, "two")?;
  let current = identity()?;
  assert_ne!((before.dev, before.ino), (current.dev, current.ino));
  assert_eq!(current.links, 1);
  Ok(())
}
fn copy_directory(source: &Path, out: &Path, depth: usize) -> Result<()> {
  ensure!(depth <= 80 && source.symlink_metadata()?.is_dir(), "Invalid plugin directory");
  fs::create_dir(out)?;
  for entry in fs::read_dir(source)? {
    let entry = entry?;
    let dest = out.join(entry.file_name());
    let kind = entry.file_type()?;
    if kind.is_dir() {
      copy_directory(&entry.path(), &dest, depth + 1)?;
    } else {
      ensure!(kind.is_file(), "Unexpected link in plugin");
      let mut output = open(&dest, "wx", None)?;
      io::copy(&mut File::open(entry.path())?, &mut output)?;
      output.set_permissions(entry.metadata()?.permissions())?;
    }
  }
  Ok(())
}

// Only extract regular files into the fresh stage created by plugin-targets.
// Reject aliases, special files, drive prefixes and expansion beyond 512 MiB.
fn unpack(file: &Path, dest: &Path) -> Result<()> {
  ensure!(
    dest.symlink_metadata()?.is_dir() && fs::read_dir(dest)?.next().is_none(),
    "Expected an empty plugin stage"
  );
  let mut zip = zip::ZipArchive::new(File::open(file)?)?;
  ensure!(zip.len() <= 50000, "Plugin contains too many entries");
  let mut remaining = 512u64 * 1024 * 1024;
  for i in 0..zip.len() {
    let mut item = zip.by_index(i)?;
    let name = item.enclosed_name().context("Plugin path escapes staging directory")?;
    ensure!(
      !item.name().contains([':', '\\', '\0'])
        && !item.is_symlink()
        && name.components().all(|c| matches!(c, Component::Normal(_))),
      "Invalid plugin archive entry"
    );
    let path = dest.join(name);
    if item.is_dir() {
      fs::create_dir_all(&path)?;
      continue;
    }
    let mode = item.unix_mode().unwrap_or(0o644);
    ensure!(
      matches!(mode & 0o170000, 0 | 0o100000) && item.size() <= remaining,
      "Invalid plugin archive file"
    );
    fs::create_dir_all(path.parent().context("Invalid plugin path")?)?;
    let mut output = open(&path, "wx", Some(mode & 0o777))?;
    let expected = item.size();
    let bytes = io::copy(&mut (&mut item).take(expected + 1), &mut output)?;
    ensure!(bytes == expected, "Unexpected plugin entry size");
    remaining -= bytes;
  }
  Ok(())
}

// Kimi publishes both compressed and executable SHA-256 digests. The worker
// verifies them on either side of this bounded, single-file decompression.
fn unpack_zstd(source: &Path, destination: &Path) -> Result<()> {
  const LIMIT: u64 = 1024 * 1024 * 1024;
  let file = File::open(source)?;
  ensure!(
    file.metadata()?.is_file() && agent_host::file_identity(&file)?.links == 1,
    "Invalid local download"
  );
  let decoder = ruzstd::decoding::StreamingDecoder::new(BufReader::new(file))?;
  let mut out = open(destination, "wx", Some(0o600))?;
  let size = io::copy(&mut decoder.take(LIMIT + 1), &mut out)?;
  ensure!((1..=LIMIT).contains(&size), "Unexpected CLI size");
  out.sync_all()?;
  Ok(())
}

fn digest(infile: &Path, algorithm: &str) -> Result<Value> {
  use sha2::{Digest, Sha256, Sha512};
  let mut file = File::open(infile)?;
  ensure!(
    file.metadata()?.is_file() && agent_host::file_identity(&file)?.links == 1,
    "Invalid local download"
  );
  match algorithm {
    "sha256" => {
      let mut hash = Sha256::new();
      io::copy(&mut file, &mut hash)?;
      Ok(json!(format!("{:x}", hash.finalize())))
    }
    "sha512" => {
      let mut hash = Sha512::new();
      io::copy(&mut file, &mut hash)?;
      Ok(json!(format!("{:x}", hash.finalize())))
    }
    _ => bail!("Unsupported digest"),
  }
}

impl Files {
  pub(super) fn io(
    &mut self,
    op: &str,
    a: &Value,
    bytes: &[u8],
    env: &Environment,
    tx: &Sender,
    out: &mut Vec<u8>,
  ) -> Result<Value> {
    if op.starts_with("path.") {
      return paths(op, a, env);
    }
    let descriptor = || id(&a[0]);
    match op {
      "fs.close" => {
        let key = descriptor()?;
        self.open.remove(&key);
        self.lines.remove(&key);
        self.watches.remove(&key);
        return Ok(Value::Null);
      }
      "fs.fstat" | "fs.fread" | "fs.fwrite" | "fs.fsync" => {
        let file = self.open.get_mut(&descriptor()?).context("File is closed")?;
        return Ok(match op {
          "fs.fstat" => attrs(&file.metadata()?, agent_host::file_identity(file)?),
          "fs.fsync" => {
            file.sync_all()?;
            Value::Null
          }
          "fs.fread" => {
            let mut data = String::new();
            file.read_to_string(&mut data)?;
            json!(data)
          }
          _ => {
            file.write_all(bytes)?;
            Value::Null
          }
        });
      }
      "fs.next" => {
        let reader = self.lines.get_mut(&descriptor()?).context("Input is closed")?;
        let mut lines = vec![];
        let mut size = 0;
        while size < 65536 && lines.len() < 256 {
          let mut line = vec![];
          let read = reader.read_until(b'\n', &mut line)?;
          if read == 0 {
            break;
          }
          size += read;
          lines.push(String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_owned());
        }
        return Ok(json!(lines));
      }
      _ => {}
    }
    let raw = text(&a[0])?;
    ensure!(!raw.is_empty() && !raw.contains('\0'), "Missing provider path");
    let path = env.cwd.join(raw);
    let dest = || -> Result<PathBuf> { Ok(env.cwd.join(text(&a[1])?)) };
    let mode = |options: &Value| options["mode"].as_u64().map(|n| n as u32);
    match op {
      "fs.stat" | "fs.lstat" => {
        let follow = op == "fs.stat";
        let stat = if follow { path.metadata()? } else { path.symlink_metadata()? };
        return Ok(attrs(&stat, agent_host::path_identity(&path, follow, &stat)?));
      }
      "fs.access" => {
        path.metadata()?;
      }
      "fs.realpath" => {
        return Ok(json!(crate::locator::normalize(&fs::canonicalize(&path)?.to_string_lossy())));
      }
      "fs.read" => {
        let data = fs::read(&path)?;
        return Ok(json!(String::from_utf8_lossy(&data)));
      }
      "fs.readBinary" => *out = fs::read(&path)?,
      "fs.readdir" => {
        let mut entries = vec![];
        for entry in fs::read_dir(&path)? {
          let entry = entry?;
          let kind = entry.file_type()?;
          entries.push(json!({"name":entry.file_name().to_string_lossy(),"file":kind.is_file(),"dir":kind.is_dir(),"link":kind.is_symlink()}));
        }
        entries.sort_unstable_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        return Ok(json!(entries));
      }
      "fs.lines" => {
        self.lines.insert(id(&a[1])?, BufReader::new(File::open(path)?));
      }
      "fs.open" => {
        self.open.insert(id(&a[1])?, open(&path, text(&a[2])?, mode(&a[3]))?);
      }
      "fs.write" => open(&path, a[1]["flag"].as_str().unwrap_or("w"), mode(&a[1]))?.write_all(bytes)?,
      "fs.mkdir" => agent_host::make_dir(&path, a[1]["recursive"] == true, mode(&a[1]))?,
      "fs.mkdtemp" => {
        let prefix = path.file_name().and_then(|v| v.to_str()).context("Invalid temporary prefix")?;
        let work = tempfile::Builder::new()
          .prefix(prefix)
          .tempdir_in(path.parent().context("Invalid temporary root")?)?;
        return Ok(json!(work.keep()));
      }
      "fs.chmod" => agent_host::chmod(&path, id(&a[1])? as u32)?,
      "fs.copyFile" => {
        io::copy(&mut File::open(path)?, &mut open(&dest()?, "wx", None)?)?;
      }
      "fs.cp" => copy_directory(&path, &dest()?, 0)?,
      "fs.rename" => fs::rename(&path, dest()?)?,
      "fs.unlink" => fs::remove_file(path)?,
      "fs.rmdir" => fs::remove_dir(path)?,
      "fs.rm" => {
        let stat = match path.symlink_metadata() {
          Ok(s) => s,
          Err(e) if a[1]["force"] == true && e.kind() == io::ErrorKind::NotFound => {
            return Ok(Value::Null);
          }
          Err(e) => return Err(e.into()),
        };
        if stat.is_dir() {
          ensure!(
            a[1]["recursive"] == true
              && path.file_name().is_some()
              && path.is_absolute()
              && !path.components().any(|c| matches!(c, Component::ParentDir))
              && path != env.home
              && path != env.temp,
            "Unexpected removal path"
          );
          fs::remove_dir_all(path)?;
        } else {
          fs::remove_file(path)?;
        }
      }
      "fs.unzip" => unpack(&path, &dest()?)?,
      "fs.zstd" => unpack_zstd(&path, &dest()?)?,
      "fs.digest" => return digest(&path, text(&a[1])?),
      "fs.watch" => {
        let key = id(&a[1])?;
        let send = tx.clone();
        let mut watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
          if let Ok(event) = event
            && !matches!(event.kind, notify::EventKind::Access(_))
          {
            for path in event.paths {
              if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                let _ = send.send(Message::Signal(json!({"watch":key,"name":name})));
              }
            }
          }
        })?;
        watcher.watch(&path, RecursiveMode::NonRecursive)?;
        self.watches.insert(key, watcher);
      }
      _ => bail!("Unknown provider file operation: {op}"),
    }
    Ok(Value::Null)
  }
}
