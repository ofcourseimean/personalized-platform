use super::super::types::ComputerGrant;
use super::*;

fn policy() -> ComputerPolicy {
    ComputerPolicy {
        enabled: true,
        profile: "trusted_workstation".into(),
        ffmpeg_path: String::new(),
        recording_directory: String::new(),
        grants: vec![],
    }
}
fn put(root: &Path, name: &str) -> PathBuf {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, b"fixture").unwrap();
    path
}

#[test]
fn searches_all_roots_and_preserves_ambiguity() {
    let tmp = tempfile::tempdir().unwrap();
    let roots = vec![tmp.path().join("C"), tmp.path().join("D")];
    put(&roots[0], "家教/数学-3-参考.pdf");
    put(&roots[0], "别处/数学-3.txt");
    put(&roots[1], "家教/资料/数学-3.DOCX");
    let find = |q| scan(&policy(), roots.clone(), q, Some("家教"), &[]).unwrap();
    let result = find("数学-3");
    assert!(result.complete);
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.entries[0].name, "数学-3.DOCX");
    assert_eq!(find("参考").entries.len(), 1);
    put(&roots[0], "家教/数学-3.docx");
    assert_eq!(find("数学-3.docx").entries.len(), 2);
    assert_eq!(
        scan(&policy(), roots.clone(), "数学-3", None, &[])
            .unwrap()
            .entries
            .len(),
        3
    );
}

#[test]
fn skips_protected_paths_and_rechecks_selection() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let mut p = policy();
    for dir in ["Windows", "AppData", ".ssh", "credentials", "拒绝", "询问"] {
        put(root, &format!("{dir}/Report.txt"));
    }
    for (dir, mode) in [("拒绝", "deny"), ("询问", "ask")] {
        p.grants.push(ComputerGrant {
            capability: "file_read".into(),
            target_kind: "directory".into(),
            target: root.join(dir).to_string_lossy().to_string(),
            mode: mode.into(),
        });
    }
    put(root, "Report.pem");
    let path = put(root, "公开/Report.txt");
    let find = |policy: &ComputerPolicy| scan(policy, vec![root.into()], "report", None, &[]);
    let result = find(&p).unwrap();
    assert!(result.complete);
    assert_eq!(result.entries.len(), 1);
    let file = &result.entries[0];
    let selected = SelectedFile {
        path: file.path.clone(),
        size: file.size,
        modified: file.modified.clone(),
    };
    validate_components(&p, root, &path).unwrap();
    assert!(validate_components(&p, root, &root.join("拒绝/Report.txt")).is_err());
    selected.check(&fs::metadata(&path).unwrap()).unwrap();
    fs::write(&path, b"changed size").unwrap();
    assert!(selected.check(&fs::metadata(&path).unwrap()).is_err());
    assert!(scan(&p, vec![root.into()], "../Report", None, &[]).is_err());
    p.profile = "standard".into();
    assert!(find(&p).is_err());
    p.profile = "trusted_workstation".into();
    p.enabled = false;
    assert!(find(&p).is_err());
}

#[test]
fn too_many_matches_never_claim_completeness() {
    let tmp = tempfile::tempdir().unwrap();
    for i in 0..=MAX_HITS {
        put(tmp.path(), &format!("{i}/target.txt"));
    }
    let result = scan(&policy(), vec![tmp.path().into()], "target", None, &[]).unwrap();
    assert!(!result.complete);
    assert_eq!(result.entries.len(), MAX_HITS);
}

#[test]
fn alias_selects_only_its_own_subtree() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    put(root, "课程/备课/资料.txt");
    put(root, "其他/资料.txt");
    let aliases = vec![files::display_path(&root.join("课程"))];
    let found = scan(&policy(), vec![root.into()], "资料", Some("家教"), &aliases).unwrap();
    assert!(found.complete);
    assert_eq!(found.entries.len(), 1);
    assert!(found.entries[0].path.contains("备课"));
}
