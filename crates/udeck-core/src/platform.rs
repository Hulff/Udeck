use std::io::Read;
use std::path::Path;
use sysinfo::System;

/// Return currently available physical RAM in MiB.
pub fn free_ram_mb() -> u64 {
    let mut sys = System::new();
    sys.refresh_memory();
    sys.available_memory() / (1024 * 1024)
}

/// Validate that a native executable exists, meets minimum byte size, and starts with
/// the expected OS executable header (`MZ` on Windows, `\x7fELF` on Linux).
pub fn validate_native_binary(
    path: &Path,
    component_name: &str,
    min_bytes: u64,
) -> Result<(), String> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(err) => {
            eprintln!(
                "[udeck] binary validation failed: component={component_name} path={} size=0 reason={err}",
                path.display()
            );
            return Err(format!(
                "Componente {component_name} ausente ou corrompido, reinstale o app (arquivo não encontrado)."
            ));
        }
    };

    if !meta.is_file() {
        eprintln!(
            "[udeck] binary validation failed: component={component_name} path={} size=0 reason=not a file",
            path.display()
        );
        return Err(format!(
            "Componente {component_name} ausente ou corrompido, reinstale o app (caminho inválido)."
        ));
    }

    let size = meta.len();
    if size < min_bytes {
        eprintln!(
            "[udeck] binary validation failed: component={component_name} path={} size={size} reason=too small (min {min_bytes})",
            path.display()
        );
        return Err(format!(
            "Componente {component_name} ausente ou corrompido, reinstale o app (tamanho inválido: {size} bytes)."
        ));
    }

    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(err) => {
            eprintln!(
                "[udeck] binary validation failed: component={component_name} path={} size={size} reason={err}",
                path.display()
            );
            return Err(format!(
                "Componente {component_name} ausente ou corrompido, reinstale o app (falha ao abrir)."
            ));
        }
    };

    let mut magic = [0u8; 4];
    if let Err(err) = file.read_exact(&mut magic) {
        eprintln!(
            "[udeck] binary validation failed: component={component_name} path={} size={size} reason={err}",
            path.display()
        );
        return Err(format!(
            "Componente {component_name} ausente ou corrompido, reinstale o app (cabeçalho ilegível)."
        ));
    }

    let valid_header = if cfg!(windows) {
        magic[0] == 0x4D && magic[1] == 0x5A
    } else if cfg!(target_os = "linux") {
        magic == [0x7F, 0x45, 0x4C, 0x46]
    } else {
        true
    };

    if !valid_header {
        let hex = format!(
            "{:02X} {:02X} {:02X} {:02X}",
            magic[0], magic[1], magic[2], magic[3]
        );
        eprintln!(
            "[udeck] binary validation failed: component={component_name} path={} size={size} reason=invalid header {hex}",
            path.display()
        );
        return Err(format!(
            "Componente {component_name} ausente ou corrompido, reinstale o app (cabeçalho inválido: {hex})."
        ));
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_header_bytes() -> [u8; 4] {
        if cfg!(windows) {
            [0x4D, 0x5A, 0x90, 0x00]
        } else {
            [0x7F, 0x45, 0x4C, 0x46]
        }
    }

    fn wrong_header_bytes() -> [u8; 4] {
        if cfg!(windows) {
            [0x7F, 0x45, 0x4C, 0x46]
        } else {
            [0x4D, 0x5A, 0x90, 0x00]
        }
    }

    #[test]
    fn rejects_missing_empty_html_and_wrong_magic_binaries() {
        let dir = std::env::temp_dir().join("udeck_platform_bin_test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let missing = dir.join("missing.exe");
        assert!(validate_native_binary(&missing, "qjs.exe", 1024).is_err());

        let empty = dir.join("empty.exe");
        std::fs::write(&empty, b"").unwrap();
        assert!(validate_native_binary(&empty, "qjs.exe", 1024).is_err());

        let html = dir.join("html.exe");
        let mut html_payload = b"<!DOCTYPE html><html>404</html>".to_vec();
        html_payload.resize(2048, b' ');
        std::fs::write(&html, html_payload).unwrap();
        assert!(validate_native_binary(&html, "qjs.exe", 1024).is_err());

        let wrong_os = dir.join("wrong_os.exe");
        let mut wrong_payload = wrong_header_bytes().to_vec();
        wrong_payload.resize(2048, 0);
        std::fs::write(&wrong_os, wrong_payload).unwrap();
        assert!(validate_native_binary(&wrong_os, "qjs.exe", 1024).is_err());

        let valid = dir.join("valid.exe");
        let mut valid_payload = valid_header_bytes().to_vec();
        valid_payload.resize(2048, 0);
        std::fs::write(&valid, valid_payload).unwrap();
        assert!(validate_native_binary(&valid, "qjs.exe", 1024).is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
