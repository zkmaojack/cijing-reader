//! Adds the icon, and packs the files named by `YUJIE_PAYLOAD` into the installer.
use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

const FILES: [&str; 3] = [
    "yujie-reader.exe",
    "uninstall.exe",
    "THIRD_PARTY_NOTICES.md",
];

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-env-changed=YUJIE_PAYLOAD");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    icon(&out);
    if env::var_os("CARGO_FEATURE_PAYLOAD").is_none() {
        return;
    }
    let folder = PathBuf::from(env::var_os("YUJIE_PAYLOAD").expect("YUJIE_PAYLOAD is not set"));
    let mut table = String::from("&[\n");
    for file in FILES {
        let source = folder.join(file);
        println!("cargo:rerun-if-changed={}", source.display());
        let data = fs::read(&source).unwrap_or_else(|err| panic!("{}: {err}", source.display()));
        let packed = out.join(format!("{file}.z"));
        fs::write(
            &packed,
            miniz_oxide::deflate::compress_to_vec_zlib(&data, 9),
        )
        .unwrap();
        table += &format!("({file:?}, {}, include_bytes!({packed:?})),\n", data.len());
    }
    fs::write(out.join("payload.rs"), table + "]").unwrap();
}

fn icon(out: &Path) {
    println!("cargo:rerun-if-changed=../assets/brand/yujie-logo.ico");
    let kits = Path::new(r"C:\Program Files (x86)\Windows Kits\10\bin");
    let rc = env::var_os("RC").map(PathBuf::from).or_else(|| {
        let mut found: Vec<PathBuf> = fs::read_dir(kits)
            .ok()?
            .flatten()
            .map(|version| version.path().join("x64/rc.exe"))
            .filter(|path| path.is_file())
            .collect();
        found.sort();
        found.pop()
    });
    let rc = rc.expect("Windows SDK resource compiler (rc.exe) was not found");
    fs::copy("../assets/brand/yujie-logo.ico", out.join("setup.ico")).unwrap();
    // Windows shows this under Properties > Details, and security software reads it too.
    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let numbers = format!("{},0", version.replace('.', ","));
    let (description, file) = if env::var_os("CARGO_FEATURE_PAYLOAD").is_some() {
        ("Yujie Reader Setup", "yujie-setup.exe")
    } else {
        ("Yujie Reader Uninstaller", "uninstall.exe")
    };
    let script = format!(
        r#"1 ICON "setup.ico"
1 VERSIONINFO
FILEVERSION {numbers}
PRODUCTVERSION {numbers}
FILEOS 0x40004
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "zkmaojack"
      VALUE "FileDescription", "{description}"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "yujie-setup"
      VALUE "OriginalFilename", "{file}"
      VALUE "ProductName", "Yujie Reader"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#
    );
    fs::write(out.join("setup.rc"), script).unwrap();
    let status = Command::new(rc)
        .current_dir(out)
        .args(["/nologo", "/fo", "setup.res", "setup.rc"])
        .status()
        .unwrap();
    assert!(status.success(), "Windows resource compilation failed");
    println!(
        "cargo:rustc-link-arg-bins={}",
        out.join("setup.res").display()
    );
}
