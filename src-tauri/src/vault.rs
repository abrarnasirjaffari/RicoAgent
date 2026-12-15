use keyring::Entry;
use serde::Serialize;

const SERVICE_NAME: &str = "tech.ricoagent.vault";

#[derive(Serialize)]
pub struct StoredSecretReceipt {
    pub alias: String,
    pub token_ref: String,
    pub stored: bool,
}

fn validate_alias(alias: &str) -> Result<(), String> {
    if alias.is_empty() || alias.len() > 64 {
        return Err("Alias must be 1..64 characters".to_string());
    }
    if !alias
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err("Alias contains invalid characters".to_string());
    }
    Ok(())
}

/// Stores a secret directly in the native OS keystore
/// (Windows Credential Manager / Linux libsecret / macOS Keychain).
/// Returns ONLY an opaque `{{vault:alias}}` token reference — never the secret value.
#[tauri::command]
pub fn vault_store_secret(alias: String, secret_value: String) -> Result<StoredSecretReceipt, String> {
    validate_alias(&alias)?;
    if secret_value.is_empty() {
        return Err("Secret value cannot be empty".to_string());
    }
    let entry = Entry::new(SERVICE_NAME, &alias).map_err(|e| e.to_string())?;
    entry.set_password(&secret_value).map_err(|e| e.to_string())?;

    Ok(StoredSecretReceipt {
        token_ref: format!("{{{{vault:{alias}}}}}"),
        alias,
        stored: true,
    })
}

/// Checks if an alias exists without ever returning the plaintext secret to the UI/agent.
#[tauri::command]
pub fn vault_has_secret(alias: String) -> Result<bool, String> {
    validate_alias(&alias)?;
    let entry = Entry::new(SERVICE_NAME, &alias).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(_) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(err) => Err(err.to_string()),
    }
}

/// Deletes a stored secret from the OS keystore.
#[tauri::command]
pub fn vault_delete_secret(alias: String) -> Result<bool, String> {
    validate_alias(&alias)?;
    let entry = Entry::new(SERVICE_NAME, &alias).map_err(|e| e.to_string())?;
    match entry.delete_credential() {
        Ok(()) => Ok(true),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(err) => Err(err.to_string()),
    }
}

/// Internal native-only resolver used by the Rust outbound proxy / blind DOM injector.
/// Intentionally NOT exposed as a `#[tauri::command]` so the WebView/AI agent can never read plaintext.
#[allow(dead_code)]
pub fn resolve_secret_internal(alias: &str) -> Result<String, String> {
    validate_alias(alias)?;
    let entry = Entry::new(SERVICE_NAME, alias).map_err(|e| e.to_string())?;
    entry.get_password().map_err(|e| e.to_string())
}
