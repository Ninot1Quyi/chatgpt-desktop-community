use super::*;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

fn session_path(home: &Path, requested: &Path) -> Result<PathBuf> {
  let folder = Path::new(".gemini/antigravity-cli/conversations");
  ensure!(
    requested.parent().is_some_and(|parent| parent == home.join(folder))
      && requested.extension().is_some_and(|ext| ext == "db")
      && requested.file_stem().and_then(|v| v.to_str()).is_some_and(|s| uuid::Uuid::parse_str(s).is_ok()),
    "Invalid Antigravity session path"
  );
  // SQLite NOFOLLOW also rejects aliases above the home directory, such as
  // macOS /var -> /private/var. Resolve only the trusted home. Neither the
  // provider subdirectories nor the database may be redirected.
  let mut path = home.canonicalize()?;
  for dir in folder {
    path.push(dir);
    ensure!(path.symlink_metadata()?.is_dir(), "Invalid Antigravity directory");
  }
  path.push(requested.file_name().context("Missing session file")?);
  let stat = path.symlink_metadata()?;
  ensure!(
    stat.is_file() && agent_host::path_identity(&path, false, &stat)?.links == 1,
    "Invalid Antigravity session file"
  );
  Ok(path)
}

// Only the statements used by antigravity-history.cjs are accepted.
// The shared handler checks the schema and the current trajectory inside
// a write transaction. Existing step rows are never modified.
#[derive(Default)]
pub(super) struct Sessions(HashMap<u64, Connection>);
impl Sessions {
  pub(super) fn io(&mut self, op: &str, args: &Value, home: &Path) -> Result<Value> {
    let token = id(&args[0])?;
    if op == "sql.open" {
      let path = session_path(home, Path::new(text(&args[1])?))?;
      let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
      )?;
      self.0.insert(token, db);
      return Ok(Value::Null);
    }
    if op == "sql.close" {
      self.0.remove(&token);
      return Ok(Value::Null);
    }
    let db = self.0.get(&token).context("Session is closed")?;
    let sql = text(&args[1])?;
    match (op, sql) {
      ("sql.exec", "PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE" | "COMMIT" | "ROLLBACK") => {
        db.execute_batch(sql)?;
      }
      ("sql.all", "SELECT trajectory_id, cascade_id, trajectory_type, source FROM trajectory_meta") => {
        let mut stmt = db.prepare(sql)?;
        let mut rows = stmt.query([])?;
        let mut items = vec![];
        while let Some(row) = rows.next()? {
          items
            .push(json!({"trajectory_id":row.get::<_,String>(0)?,"cascade_id":row.get::<_,String>(1)?,
            "trajectory_type":row.get::<_,i64>(2)?,"source":row.get::<_,i64>(3)?}));
          if items.len() > 1 {
            break;
          }
        }
        return Ok(json!(items));
      }
      (
        "sql.get",
        "SELECT 1 FROM sqlite_master WHERE type='trigger' OR (name='steps' AND type!='table') LIMIT 1"
        | "SELECT 1 FROM steps WHERE idx=(SELECT MAX(idx) FROM steps) AND status=3 AND step_type=15",
      ) => {
        return Ok(Value::Bool(db.prepare(sql)?.exists([])?));
      }
      ("sql.get", "SELECT COUNT(*) AS n, MAX(idx) AS last, SUM(step_type=14) AS users FROM steps") => {
        return Ok(db.query_row(sql, [], |row| {
          Ok(json!({"n":row.get::<_,i64>(0)?, "last":row.get::<_,Option<i64>>(1)?,
            "users":row.get::<_,Option<i64>>(2)?}))
        })?);
      }
      (
        "sql.run",
        "INSERT INTO steps (idx,step_type,status,metadata,step_payload,step_format) VALUES (?,?,3,?,?,0)",
      ) => {
        ensure!(!db.is_autocommit(), "Session transaction required");
        db.execute(
          sql,
          rusqlite::params![
            id(&args[2])?,
            id(&args[3])?,
            STANDARD.decode(text(&args[4])?)?,
            STANDARD.decode(text(&args[5])?)?
          ],
        )?;
      }
      _ => bail!("Unexpected session operation"),
    }
    Ok(Value::Null)
  }
}

#[test]
fn session_database_stays_under_the_resolved_home_and_rejects_aliases() -> Result<()> {
  let tmp = tempfile::tempdir()?;
  let home = tmp.path().join("测试工作区");
  let folder = home.join(".gemini/antigravity-cli/conversations");
  std::fs::create_dir_all(&folder)?;
  let name = format!("{}.db", uuid::Uuid::new_v4());
  let db = folder.join(&name);
  let outside = tmp.path().join(&name);
  std::fs::write(&db, [])?;
  assert_eq!(session_path(&home, &db)?, db.canonicalize()?);
  std::fs::hard_link(&db, &outside)?;
  assert!(session_path(&home, &db).is_err());
  std::fs::remove_file(&db)?;
  assert!(session_path(&home, &outside).is_err());
  assert!(session_path(&home, &folder.join("../").join(&name)).is_err());
  Ok(())
}
