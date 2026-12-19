use anyhow::Result;
use iroh::{Endpoint, EndpointId, endpoint::presets};
use proposer_link::{ALPN, key};
use tokio::{
    io::{AsyncBufReadExt, BufReader, stdin},
    time::{Duration, timeout},
};
#[tokio::main]
async fn main() -> Result<()> {
    let mut args = std::env::args().skip(1).peekable();
    if args.peek().is_some_and(|arg| arg == "--pair") {
        return pair().await;
    }
    let phones = args
        .map(|id| id.parse::<EndpointId>())
        .collect::<Result<Vec<_>, _>>()?;
    anyhow::ensure!(!phones.is_empty(), "Missing phone ID");
    let mut lines = BufReader::new(stdin()).lines();
    let seed = lines.next_line().await?.unwrap_or_default();
    let ep = Endpoint::builder(presets::N0)
        .secret_key(key(&seed)?)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await?;
    println!("{}", ep.id());
    serve(ep, phones, lines, |peer, bytes| {
        println!("{} {}", peer, hex::encode(bytes))
    })
    .await
}

// A disposable endpoint never has a handle to the workspace RPC or watch queue.
async fn pair() -> Result<()> {
    let mut lines = BufReader::new(stdin()).lines();
    let token = lines.next_line().await?.unwrap_or_default();
    anyhow::ensure!(token.len() == 48);
    let ep = Endpoint::builder(presets::N0)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await?;
    println!("{}", ep.id());
    loop {
        let incoming = tokio::select! {
            _ = lines.next_line() => return Ok(()),
            Some(incoming) = ep.accept() => incoming,
        };
        let Ok(Ok((conn, mut tx))) = timeout(Duration::from_secs(5), async {
            let conn = incoming.await?;
            let (tx, mut rx) = conn.accept_bi().await?;
            anyhow::ensure!(rx.read_to_end(48).await? == token.as_bytes());
            Ok::<_, anyhow::Error>((conn, tx))
        })
        .await
        else {
            continue;
        };
        println!("{}", conn.remote_id());
        if let Some(id) = lines.next_line().await? {
            tx.write_all(id.as_bytes()).await?;
            tx.finish()?;
            let _ = timeout(Duration::from_secs(4), tx.stopped()).await;
        }
        return Ok(());
    }
}

async fn serve(
    ep: Endpoint,
    phones: Vec<EndpointId>,
    mut lines: tokio::io::Lines<impl tokio::io::AsyncBufRead + Unpin>,
    write: impl Fn(EndpointId, Vec<u8>),
) -> Result<()> {
    let phones = std::sync::Arc::new(phones);
    let (queue, mut requests) =
        tokio::sync::mpsc::channel::<(EndpointId, Vec<u8>, tokio::sync::oneshot::Sender<String>)>(
            1,
        );
    // Notifications travel independently of the single outstanding owner RPC.
    let (updates, _) = tokio::sync::watch::channel(String::new());
    let mut pending: Option<tokio::sync::oneshot::Sender<String>> = None;
    loop {
        let incoming = tokio::select! {
            line = lines.next_line() => {
                let Some(line) = line? else { break };
                if let Some(summary) = line.strip_prefix('!') {
                    updates.send_replace(summary.to_owned());
                } else if let Some(reply) = pending.take() {
                    let _ = reply.send(line);
                }
                continue
            },
            Some((peer, data, reply)) = requests.recv(), if pending.is_none() => {
                write(peer, data);
                pending = Some(reply);
                continue
            },
            Some(item) = ep.accept() => item,
        };
        let phones = phones.clone();
        let queue = queue.clone();
        let mut changes = updates.subscribe();
        tokio::spawn(async move {
            let Ok(Ok(conn)) = timeout(Duration::from_secs(8), incoming).await else {
                return;
            };
            if !phones.contains(&conn.remote_id()) {
                return;
            }
            let _ = async {
                let (mut tx, mut rx) = timeout(Duration::from_secs(5), conn.accept_bi()).await??;
                let bytes = timeout(Duration::from_secs(5), rx.read_to_end(65536)).await??;
                let response = if let Some(last) = bytes.strip_prefix(b"watch:") {
                    if changes.borrow_and_update().as_bytes() == last {
                        // Renew subscriptions periodically to recover from network changes.
                        let _ = timeout(Duration::from_secs(60), changes.changed()).await;
                    }
                    changes.borrow().clone()
                } else {
                    let (send, receive) = tokio::sync::oneshot::channel();
                    queue
                        .try_send((conn.remote_id(), bytes, send))
                        .map_err(|_| anyhow::anyhow!("busy"))?;
                    receive.await?
                };
                tx.write_all(response.as_bytes()).await?;
                tx.finish()?;
                let _ = timeout(Duration::from_secs(5), tx.stopped()).await;
                Ok::<(), anyhow::Error>(())
            }
            .await;
        });
    }
    Ok(())
}

#[tokio::test]
async fn only_pinned_phone_reaches_parent() -> Result<()> {
    use tokio::io::AsyncWriteExt;
    let server = Endpoint::builder(presets::Minimal)
        .alpns(vec![ALPN.to_vec()])
        .bind()
        .await?;
    let phone = Endpoint::bind(presets::Minimal).await?;
    let stranger = Endpoint::bind(presets::Minimal).await?;
    let addr = server.addr();
    let (mut parent, pipe) = tokio::io::duplex(64);
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let task = tokio::spawn(serve(
        server,
        vec![phone.id()],
        BufReader::new(pipe).lines(),
        move |peer, data| tx.send((peer, data)).unwrap(),
    ));
    let result = timeout(Duration::from_secs(8), async {
        assert!(
            proposer_link::request(&stranger, addr.clone(), "blocked")
                .await
                .is_err()
        );
        parent.write_all(b"!first\n").await.unwrap();
        assert_eq!(
            proposer_link::request(&phone, addr.clone(), "watch:")
                .await
                .unwrap(),
            "first"
        );
        let watch = proposer_link::request(&phone, addr.clone(), "watch:first");
        let client = proposer_link::request(&phone, addr, "tasks");
        let host = async {
            assert_eq!(rx.recv().await.unwrap(), (phone.id(), b"tasks".to_vec()));
            parent.write_all(b"!second\nok\n").await.unwrap();
        };
        let (response, _, update) = tokio::join!(client, host, watch);
        assert_eq!(update.unwrap(), "second");
        assert_eq!(response.unwrap(), "ok");
    })
    .await;
    task.abort();
    result?;
    Ok(())
}
