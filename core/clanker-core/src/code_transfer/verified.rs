//! Bring here prepares and checks a private copy. The resolver can replace
//! individual conflict hunks, never choose paths or edit the rest of the merge.
use super::*;

pub struct MergePreview {
    root: PathBuf,
    here: Snapshot,
    dir: PathBuf,
    tree: String,
    changes: Vec<FileChange>,
    hunks: Vec<Hunk>,
    sealed: bool,
}

#[derive(Serialize)]
struct Hunk {
    path: String,
    start: usize,
    end: usize,
    before: String,
    conflict: String,
    after: String,
}

impl Drop for MergePreview {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn io_err(e: std::io::Error) -> CodeError {
    CodeError(format!(
        "Cannot prepare a private copy for verification. {e}"
    ))
}

// An older Bring here could have left a previous conflict inside this one.
// Keep it together so the model sees the complete disagreement.
fn hunks(path: &str, text: &str) -> Result<Vec<Hunk>> {
    let lines: Vec<_> = text.split_inclusive('\n').collect();
    let mut result = Vec::new();
    let (mut depth, mut start, mut separator) = (0usize, 0, false);
    for (i, line) in lines.iter().enumerate() {
        let line = line.trim_start();
        if line.starts_with("<<<<<<<") {
            if depth == 0 {
                start = i;
                separator = false;
            }
            depth += 1;
        } else if depth == 1 && line.trim_end() == "=======" {
            separator = true;
        } else if line.starts_with(">>>>>>>") {
            if depth == 0 || depth == 1 && !separator {
                return fail(format!(
                    "Incomplete conflict in {path}. Review it before merging."
                ));
            }
            depth -= 1;
            if depth == 0 {
                result.push(Hunk {
                    path: path.to_owned(),
                    start,
                    end: i + 1,
                    before: lines[start.saturating_sub(8)..start].concat(),
                    conflict: lines[start..=i].concat(),
                    after: lines[i + 1..(i + 9).min(lines.len())].concat(),
                });
            }
        }
    }
    if depth != 0 {
        return fail(format!("Incomplete conflict in {path}."));
    }
    Ok(result)
}

impl MergePreview {
    pub fn new(root: &Path, base: &str, result: &str) -> Result<Self> {
        check_commit(base)?;
        check_commit(result)?;
        let here = snapshot_in_root(root, "Clanker: before verification")?;
        let (tree, conflicts) = merged_tree(root, base, &here.commit, result)?;
        let changes = changes(root, &here.tree, &tree)?;
        let blocked = blocked_by_other_files(root, &tree, &changes);
        if !blocked.is_empty() {
            return fail(format!(
                "Would overwrite an excluded file. Review {}.",
                blocked.join(", ")
            ));
        }
        let dir = temp_file("merge");
        fs::create_dir(&dir).map_err(io_err)?;
        let mut plan = Self {
            root: root.into(),
            dir,
            here,
            tree,
            changes,
            hunks: Vec::new(),
            sealed: false,
        };
        let index = TempIndex(temp_file("index"));
        let index_path = index.path();
        let env = [("GIT_INDEX_FILE", index_path.as_str())];
        git_with(root, &["read-tree", &plan.tree], &env, None)?;
        let prefix = format!("--prefix={}/", git_path(&plan.dir));
        git_with(root, &["checkout-index", "--all", &prefix], &env, None)?;
        // Expose local dependencies read-only for verification commands (typecheck/build/tests).
        // `contents()` runs `git add -u` against `self.tree`, so untracked links never come home.
        let src_nm = root.join("node_modules");
        let dst_nm = plan.dir.join("node_modules");
        if src_nm.is_dir() && !dst_nm.exists() {
            #[cfg(unix)]
            let _ = std::os::unix::fs::symlink(&src_nm, &dst_nm);
            #[cfg(windows)]
            let _ = std::os::windows::fs::symlink_dir(&src_nm, &dst_nm);
        }
        let git_conflicts: BTreeSet<_> = conflicts.iter().cloned().collect();
        let mut paths = git_conflicts.clone();
        // Include markers saved as ordinary text by an earlier transfer, even
        // when Git sees a clean addition. Skip binary files and unchanged paths.
        let grep = run(
            root,
            &[
                "grep",
                "-I",
                "-l",
                "-z",
                "-E",
                "^[[:space:]]*(<<<<<<<|>>>>>>>)",
                &plan.tree,
                "--",
            ],
            &[],
            None,
        )?;
        if grep.code != 0 && grep.code != 1 {
            return fail("Could not check the merge for conflict markers.");
        }
        let incoming: BTreeSet<_> = super::changes(root, base, result)?
            .into_iter()
            .map(|c| c.path)
            .collect();
        for entry in nul_list(&String::from_utf8_lossy(&grep.stdout)) {
            if let Some((_, path)) = entry.split_once(':') {
                if incoming.contains(path) || plan.changes.iter().any(|c| c.path == path) {
                    paths.insert(path.to_owned());
                }
            }
        }
        let canonical = plan.dir.canonicalize().map_err(io_err)?;
        for path in paths {
            let from_git = git_conflicts.contains(&path);
            if looks_secret(&path)
                || Path::new(&path)
                    .components()
                    .any(|c| !matches!(c, Component::Normal(_)))
            {
                if !from_git {
                    continue;
                }
                return fail(format!(
                    "Resolve {path} locally. It cannot be shared with a model."
                ));
            }
            let file = plan.dir.join(&path);
            let meta = match fs::symlink_metadata(&file) {
                Ok(meta) => meta,
                Err(_) if !from_git => continue,
                Err(_) => return fail(format!("Review deletion or rename of {path}.")),
            };
            if !meta.is_file()
                || meta.len() > 8 * 1024 * 1024
                || !file.canonicalize().is_ok_and(|p| p.starts_with(&canonical))
            {
                if !from_git {
                    continue;
                }
                return fail(format!("Review the file type or size of {path}."));
            }
            let text = match fs::read_to_string(&file) {
                Ok(text) => text,
                Err(_) if !from_git => continue,
                Err(_) => return fail(format!("Choose which binary version of {path} to keep.")),
            };
            let parts = match hunks(&path, &text) {
                Ok(parts) => parts,
                // A non-conflicted doc or test fixture may contain literal `<<<<<<<` examples.
                Err(_) if !from_git => continue,
                Err(err) => return Err(err),
            };
            if parts.is_empty() || text.contains('\0') {
                if !from_git {
                    continue;
                }
                return fail(format!(
                    "Review both versions of {path}. Git found a structural conflict."
                ));
            }
            plan.hunks.extend(parts);
        }
        Ok(plan)
    }

    pub fn describe(&self) -> Result<serde_json::Value> {
        let hunks = serde_json::to_value(&self.hunks).map_err(|e| CodeError(e.to_string()))?;
        if self.hunks.len() > 64 || hunks.to_string().len() > 96 * 1024 {
            return fail("Too many conflicting lines to resolve safely in one turn.");
        }
        Ok(
            serde_json::json!({"dir":self.dir,"root":self.root,"hunks":hunks,"changes":self.changes}),
        )
    }

    // Only the files extracted from Git enter this index. Test reports and
    // generated build outputs created during verification never come home.
    fn contents(&self) -> Result<String> {
        let index = TempIndex(temp_file("index"));
        let index_path = index.path();
        let dir = git_path(&self.dir);
        let env = [
            ("GIT_INDEX_FILE", index_path.as_str()),
            ("GIT_WORK_TREE", dir.as_str()),
        ];
        git_with(&self.root, &["read-tree", &self.tree], &env, None)?;
        git_with(&self.root, &["add", "-u", "--", "."], &env, None)?;
        Ok(git_with(&self.root, &["write-tree"], &env, None)?
            .trim()
            .to_owned())
    }

    pub fn resolve(&mut self, replacements: &[String]) -> Result<()> {
        if self.sealed || replacements.len() != self.hunks.len() {
            return fail("The resolver did not account for every conflict.");
        }
        let mut files = BTreeMap::<String, Vec<String>>::new();
        for (h, replacement) in self.hunks.iter().zip(replacements).rev() {
            if replacement.contains('\0')
                || replacement.lines().any(|s| {
                    let s = s.trim();
                    s.starts_with("<<<<<<<")
                        || s.starts_with(">>>>>>>")
                        || s.starts_with("|||||||")
                        || s == "======="
                })
            {
                return fail("The resolution still contains conflict markers.");
            }
            let path = self.dir.join(&h.path);
            let lines = match files.entry(h.path.clone()) {
                std::collections::btree_map::Entry::Vacant(v) => v.insert(
                    fs::read_to_string(&path)
                        .map_err(io_err)?
                        .split_inclusive('\n')
                        .map(String::from)
                        .collect(),
                ),
                std::collections::btree_map::Entry::Occupied(o) => o.into_mut(),
            };
            if lines.get(h.start..h.end).map(|s| s.concat()).as_deref() != Some(&h.conflict) {
                return fail("The conflict changed during resolution.");
            }
            let eol = if h.conflict.contains("\r\n") {
                "\r\n"
            } else {
                "\n"
            };
            let mut value = replacement.replace("\r\n", "\n").replace('\n', eol);
            if !value.is_empty() && !value.ends_with('\n') && h.conflict.ends_with('\n') {
                value.push_str(eol);
            }
            lines.splice(h.start..h.end, [value]);
        }
        for (path, lines) in &files {
            fs::write(self.dir.join(path), lines.concat()).map_err(io_err)?;
        }
        let tree = self.contents()?;
        if changes(&self.root, &self.tree, &tree)?
            .iter()
            .any(|c| !files.contains_key(&c.path))
        {
            return fail("The resolver modified files outside the conflicts.");
        }
        self.tree = tree;
        self.sealed = true;
        Ok(())
    }

    pub fn apply(self, undo_ref: &str) -> Result<ApplyOutcome> {
        if !self.sealed || self.contents()? != self.tree {
            return fail("Verification changed source files. Nothing was applied.");
        }
        apply_inner(
            &self.root,
            &self.here.commit,
            &self.tree,
            undo_ref,
            false,
            Some(&self.here),
        )
    }
}
