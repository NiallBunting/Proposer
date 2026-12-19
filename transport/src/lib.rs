use anyhow::Result;
use iroh::{Endpoint, EndpointAddr, SecretKey};
use tokio::time::{Duration, timeout};
pub const ALPN: &[u8] = b"proposer/phone/1";
pub fn key(seed: &str) -> Result<SecretKey> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(seed, &mut bytes)?;
    Ok(SecretKey::from_bytes(&bytes))
}
pub async fn request(ep: &Endpoint, host: impl Into<EndpointAddr>, body: &str) -> Result<String> {
    timeout(Duration::from_secs(100), async {
        let conn = timeout(Duration::from_secs(18), ep.connect(host, ALPN)).await??;
        let (mut tx, mut rx) = conn.open_bi().await?;
        tx.write_all(body.as_bytes()).await?;
        tx.finish()?;
        let data = rx.read_to_end(4 * 1024 * 1024).await?;
        Ok(String::from_utf8(data)?)
    })
    .await?
}

#[cfg(target_os = "android")]
mod android {
    use super::*;
    use iroh::endpoint::presets;
    use jni::{
        JNIEnv,
        objects::{JObject, JString},
        sys::jstring,
    };
    use std::sync::OnceLock;
    use tokio::{runtime::Runtime, sync::OnceCell};

    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    static CLIENT: OnceCell<Endpoint> = OnceCell::const_new();

    #[unsafe(no_mangle)]
    pub extern "system" fn Java_org_proposer_Main_exchange(
        mut env: JNIEnv,
        _class: jni::objects::JClass,
        activity: JObject,
        seed: JString,
        host: JString,
        body: JString,
    ) -> jstring {
        let result = (|| -> Result<String> {
            let seed: String = env.get_string(&seed)?.into();
            let host: String = env.get_string(&host)?.into();
            let body: String = env.get_string(&body)?.into();
            let secret = key(&seed)?;
            if host.is_empty() {
                return Ok(secret.public().to_string());
            }
            static INIT: std::sync::Once = std::sync::Once::new();
            let vm = env.get_java_vm()?.get_java_vm_pointer();
            let app = env
                .call_method(
                    activity,
                    "getApplicationContext",
                    "()Landroid/content/Context;",
                    &[],
                )?
                .l()?;
            let global = env.new_global_ref(app)?;
            INIT.call_once(|| {
                // Iroh's Android DNS resolver borrows these for the process lifetime.
                let ptr = global.as_obj().as_raw();
                std::mem::forget(global);
                unsafe { iroh::dns::install_android_jni_context(vm.cast(), ptr.cast()) }
            });
            let rt = RUNTIME.get_or_init(|| Runtime::new().unwrap());
            rt.block_on(async {
                let ep = CLIENT
                    .get_or_try_init(|| Endpoint::builder(presets::N0).secret_key(secret).bind())
                    .await?;
                request(ep, host.parse::<iroh::EndpointId>()?, &body).await
            })
        })();
        env.new_string(result.unwrap_or_default())
            .map(|v| v.into_raw())
            .unwrap_or(std::ptr::null_mut())
    }
}
