//! Opt-in household recommendations. Never merge remote profiles by display name.
use crate::{
    models::{AppError, HistoryItem, MediaItem, MediaKind},
    online::ResolverSession,
    provider::normalize_search_name,
    state::{AppState, activity_scopes},
    store::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Deserialize, Serialize)]
pub struct RemoteProfile {
    id: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    base_url: String,
    local_id: String,
    provider_id: Option<String>,
    remote_id: String,
    sync: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Picks {
    items: Vec<MediaItem>,
    state: String,
    retry_after_s: u64,
}

fn invalid() -> AppError {
    AppError::provider(
        "Check your household profile in Online Library settings.",
        false,
    )
}

fn secure(session: &ResolverSession) -> Result<(), AppError> {
    if session.base.scheme() != "https" && session.base.host_str() != Some("127.0.0.1") {
        return Err(AppError::validation(
            "Household recommendations require HTTPS.",
        ));
    }
    Ok(())
}

async fn profiles(session: &ResolverSession) -> Result<Vec<RemoteProfile>, AppError> {
    secure(session)?;
    let data = session.request("v1/profiles", &[], None).await?;
    serde_json::from_value(data["profiles"].clone()).map_err(|_| invalid())
}

#[tauri::command]
pub async fn household_profiles(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<RemoteProfile>, AppError> {
    let (session, _) = state.online.session()?;
    profiles(&session).await
}

fn fingerprint(data: &str) -> String {
    format!("{:x}", Sha256::digest(data.as_bytes()))
}

fn update(h: &HistoryItem, profile: &str, epoch: u64, device: &str) -> Option<Value> {
    let item = h.item.as_ref()?;
    let kind = match h.media_ref.kind {
        MediaKind::Movie => "movie",
        MediaKind::Series => "tv",
        MediaKind::Live => return None,
    };
    if h.media_ref.id.contains(":/replay")
        || h.position_ms <= 0
        || item.name.trim().is_empty()
        || item.name.contains("://")
    {
        return None;
    }
    let source = fingerprint(&format!("{device}:{kind}:{}", h.media_ref.id));
    let session = fingerprint(&format!("{source}:{:?}", h.episode_id));
    let year = item
        .year
        .as_deref()
        .and_then(|s| s.parse::<u32>().ok())
        .filter(|v| *v <= 2200);
    // Resume offsets can include seeks. They are weak signals, never proof of completion.
    Some(
        json!({"profileId":profile,"epoch":epoch,"sessionId":session,"revision":h.updated_at_ms,
        "sourceId":source,"kind":kind,"title":item.name.chars().take(145).collect::<String>(),
        "year":year,"playedMs":h.position_ms.min(604800000),"durationMs":h.duration_ms.clamp(0,604800000),
        "updatedAt":h.updated_at_ms,"approximate":true}),
    )
}

fn verify(store: &Store, args: &Choice) -> Result<(), AppError> {
    if store.active_profile()?.as_deref() != Some(args.local_id.as_str())
        || store.active_provider_id()? != args.provider_id
        || store.preference("online_base_url")?.as_deref() != Some(args.base_url.as_str())
    {
        return Err(invalid());
    }
    Ok(())
}

async fn sync(
    state: &AppState,
    session: &ResolverSession,
    args: &Choice,
) -> Result<String, AppError> {
    // Separate mappings for each provider/profile/target. Re-enabling reuses the same identity.
    let key = format!(
        "household:{}",
        fingerprint(
            &json!([
                session.scope(),
                args.provider_id,
                args.local_id,
                args.remote_id
            ])
            .to_string()
        )
    );
    let (device, name) = state.with_store(|s| {
        verify(s, args)?;
        let device = match s.preference(&key)? {
            Some(v) => v,
            None => {
                let v = Uuid::new_v4().to_string();
                s.set_preference(&key, &v)?;
                v
            }
        };
        let profile = s
            .profiles()?
            .into_iter()
            .find(|p| p.id == args.local_id)
            .ok_or_else(invalid)?;
        Ok((device, profile.name))
    })?;
    let create = args.remote_id == "new";
    let mappings = if create {
        json!([{"localId":args.local_id,"name":name}])
    } else {
        json!([])
    };
    let registration = session
        .request(
            "v1/devices/register",
            &[],
            Some(json!({"deviceId":device,"profiles":mappings})),
        )
        .await?;
    let mapping = if create {
        registration["mappings"][0].clone()
    } else {
        session
            .request(
                "v1/devices/profiles/link",
                &[],
                Some(json!({"deviceId":device,"localId":args.local_id,"profileId":args.remote_id})),
            )
            .await?
    };
    let profile = mapping["profileId"].as_str().ok_or_else(invalid)?;
    if !create && profile != args.remote_id {
        return Err(invalid());
    }
    let epoch = mapping["epoch"].as_u64().ok_or_else(invalid)?;
    // A profile created here can later be selected by its UUID. Keep one
    // checkpoint and one stable source identity across both choices.
    let identity = fingerprint(
        &json!([session.scope(), args.provider_id, args.local_id, profile]).to_string(),
    );
    let marker = format!("household:{identity}:checkpoint");
    let (updates, latest) = state.with_store(|s| {
        verify(s, args)?;
        let mut rows = Vec::new();
        for scope in activity_scopes(s)? {
            rows.extend(s.history_items(&scope, &args.local_id)?);
        }
        rows.sort_by_key(|h| std::cmp::Reverse(h.updated_at_ms));
        let latest = rows.first().map_or(0, |h| h.updated_at_ms);
        let previous = s
            .preference(&marker)?
            .map(|v| serde_json::from_str::<(String, u64, i64)>(&v).map_err(|_| invalid()))
            .transpose()?;
        let since = match previous {
            Some((ref id, e, _)) if id != profile || e != epoch => latest,
            Some((_, _, t)) => t,
            None => 0,
        };
        let updates = rows
            .iter()
            .filter(|h| h.updated_at_ms > since)
            .filter_map(|h| update(h, profile, epoch, &identity))
            .take(50)
            .collect::<Vec<_>>();
        Ok((updates, latest.max(since)))
    })?;
    if !updates.is_empty() {
        let result = session
            .request(
                "v1/watch/batch",
                &[],
                Some(json!({"deviceId":device,"updates":updates})),
            )
            .await?;
        if result["accepted"].as_array().map(Vec::len) != Some(updates.len()) {
            return Err(invalid());
        }
    }
    state
        .with_store(|s| s.set_preference(&marker, &json!([profile, epoch, latest]).to_string()))?;
    Ok(profile.to_owned())
}

fn matches(item: &MediaItem, title: &str, year: &str) -> bool {
    let name = normalize_search_name(&item.name);
    let clean = normalize_search_name(title);
    !clean.is_empty()
        && (name == clean || (!year.is_empty() && name == format!("{clean} ({year})")))
        && (year.is_empty()
            || item
                .year
                .as_deref()
                .is_none_or(|y| y.is_empty() || y == year))
}

fn cards(
    store: &Store,
    session: &ResolverSession,
    args: &Choice,
    page: &Value,
) -> Result<Vec<MediaItem>, AppError> {
    let mut items = Vec::new();
    let mut seen = Vec::new();
    for scope in activity_scopes(store)? {
        seen.extend(
            store
                .history_items(&scope, &args.local_id)?
                .into_iter()
                .filter_map(|h| h.item),
        );
    }
    for row in page["items"]
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .take(20)
    {
        let Some(title) = row["title"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 200)
        else {
            continue;
        };
        let (kind, label) = match row["kind"].as_str() {
            Some("tv") => (MediaKind::Series, "tv"),
            Some("movie") => (MediaKind::Movie, "movie"),
            _ => continue,
        };
        let year = row["year"]
            .as_u64()
            .filter(|y| *y > 0)
            .map(|y| y.to_string())
            .unwrap_or_default();
        if seen
            .iter()
            .any(|i| i.media_ref.kind == kind && matches(i, title, &year))
        {
            continue;
        }
        if let Some(provider) = &args.provider_id {
            let results = store.query_catalog(
                provider,
                Some(kind),
                None,
                Some(title),
                0,
                40,
                Some("title"),
            )?;
            let mut candidates = results
                .items
                .into_iter()
                .filter(|i| matches(i, title, &year));
            if let Some(item) = candidates.next()
                && candidates.next().is_none()
            {
                items.push(item);
                continue;
            }
        }
        let Some(tmdb) = row["tmdbId"].as_u64() else {
            continue;
        };
        let online = row["onlineId"]
            .as_str()
            .and_then(|id| id.strip_prefix(&format!("gd:{label}:")))
            .filter(|s| !s.starts_with("/replay"));
        let raw = json!({
            "kind":label, "name":title, "year":year,
            "id":online.unwrap_or("/discovery"), "poster":row["poster"]
        });
        let Ok(mut item) = session.map_item(&raw) else {
            continue;
        };
        if online.is_some() {
            store.cache_online_item(&session.scope(), &item, None)?;
        } else {
            item.media_ref.id = format!("discover:{label}:{tmdb}");
            item.category_name = Some("Find in Search".into());
        }
        items.push(item);
    }
    Ok(items)
}

#[tauri::command]
pub async fn household_picks(
    state: tauri::State<'_, AppState>,
    args: Choice,
) -> Result<Picks, AppError> {
    let (session, generation) = state.online.session()?;
    secure(&session)?;
    if args.base_url != session.base.as_str()
        || (Uuid::parse_str(&args.remote_id).is_err() && !(args.sync && args.remote_id == "new"))
    {
        return Err(invalid());
    }
    state.with_store(|s| verify(s, &args))?;
    let profile = if args.sync {
        sync(&state, &session, &args).await?
    } else {
        args.remote_id.clone()
    };
    let page = session
        .request(
            "v1/recommendations",
            &[("profileId", &profile), ("limit", "20")],
            None,
        )
        .await?;
    state.with_store(|s| {
        verify(s, &args)?;
        if !state.online.is_current(&session.scope(), generation) {
            return Err(invalid());
        }
        Ok(Picks {
            items: cards(s, &session, &args, &page)?,
            state: page["state"].as_str().unwrap_or("unknown").into(),
            retry_after_s: page["retryAfterS"].as_u64().unwrap_or(60).clamp(15, 600),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(session: &ResolverSession) -> (Store, Choice) {
        let mut db = Store::open_memory().unwrap();
        db.ensure_online_scope(session).unwrap();
        let choice = Choice {
            base_url: session.base.to_string(),
            local_id: db.active_profile().unwrap().unwrap(),
            provider_id: None,
            remote_id: Uuid::new_v4().to_string(),
            sync: false,
        };
        (db, choice)
    }

    #[test]
    fn only_resolvable_ids_can_open_directly_and_profile_switch_invalidates_request() {
        let session = ResolverSession::new("https://example.test", "id", "secret").unwrap();
        let (db, mut choice) = fixture(&session);
        verify(&db, &choice).unwrap();
        let page = json!({"items":[
            {"title":"Night Shift","kind":"movie","tmdbId":1,"onlineId":"gd:movie:/m1234","year":2024},
            {"title":"Summer","kind":"tv","tmdbId":2,"onlineId":null},
            {"title":"Winter","kind":"tv","tmdbId":3,"onlineId":"gd:movie:/m1234"}
        ]});
        let items = cards(&db, &session, &choice, &page).unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(
            session.upstream_id(&items[0].media_ref.id).unwrap(),
            "/m1234"
        );
        assert_eq!(items[1].media_ref.id, "discover:tv:2");
        assert_eq!(items[2].media_ref.id, "discover:tv:3");
        assert!(!matches(&items[0], "Night Shift", "1996"));
        choice.local_id = "other".into();
        assert!(verify(&db, &choice).is_err());
    }

    #[test]
    fn watch_updates_are_idempotent_approximate_and_exclude_games() {
        let session = ResolverSession::new("https://example.test", "id", "secret").unwrap();
        let item = session
            .map_item(&json!({"kind":"movie","id":"/m1234","name":"Summer"}))
            .unwrap();
        let mut h = HistoryItem {
            media_ref: item.media_ref.clone(),
            item: Some(item),
            episode_id: None,
            position_ms: 70,
            duration_ms: 100,
            updated_at_ms: 10,
            completed: false,
        };
        let data = update(&h, "profile", 1, "device").unwrap();
        assert_eq!(data["approximate"], true);
        assert!(!data.to_string().contains("m1234"));
        h.updated_at_ms = 12;
        let next = update(&h, "profile", 1, "device").unwrap();
        assert_eq!(next["sessionId"], data["sessionId"]);
        assert_eq!(next["revision"], 12);
        h.media_ref.id = "online:abc:/replay12345".into();
        assert!(update(&h, "profile", 1, "device").is_none());
        h.media_ref.kind = MediaKind::Live;
        assert!(update(&h, "profile", 1, "device").is_none());
    }

    #[test]
    #[ignore = "Requires an empty, disposable loopback resolver with no real credentials"]
    fn sync_fixture() {
        let port = std::env::var("HOUSEHOLD_FIXTURE_PORT")
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let session =
            ResolverSession::new(&format!("http://127.0.0.1:{port}"), "fixture", "fixture")
                .unwrap();
        let path = std::env::temp_dir().join(format!("household-{}.sqlite", Uuid::new_v4()));
        let state = AppState::new(path.clone(), Box::new(crate::credentials::OsCredentials));
        let mut args = state
            .with_store(|db| {
                db.ensure_online_scope(&session)?;
                let item = session.map_item(
                    &json!({"name":"Fixture movie","kind":"movie","id":"/m42","year":"2024"}),
                )?;
                let local_id = db.active_profile()?.unwrap();
                db.cache_online_item(&session.scope(), &item, None)?;
                db.save_history(
                    &session.scope(),
                    &local_id,
                    "movie",
                    &item.media_ref.id,
                    "",
                    900000,
                    3600000,
                    123456789,
                )?;
                Ok(Choice {
                    base_url: session.base.to_string(),
                    local_id,
                    provider_id: None,
                    remote_id: "new".into(),
                    sync: true,
                })
            })
            .unwrap();
        tauri::async_runtime::block_on(async {
            let id = sync(&state, &session, &args).await.unwrap();
            assert_eq!(sync(&state, &session, &args).await.unwrap(), id);
            args.remote_id = id.clone();
            assert_eq!(sync(&state, &session, &args).await.unwrap(), id);
        });
        drop(state);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    #[ignore = "Read-only smoke test against a configured household resolver"]
    fn read_household() {
        let var = |k| std::env::var(k).unwrap();
        tauri::async_runtime::block_on(async {
            let session = ResolverSession::new(
                &var("HOUSEHOLD_URL"),
                &var("CF_ACCESS_CLIENT_ID"),
                &format!(
                    "marquee-v1:{}:{}",
                    var("CF_ACCESS_CLIENT_SECRET"),
                    var("RESOLVER_TOKEN")
                ),
            )
            .unwrap();
            let (db, choice) = fixture(&session);
            let profile = profiles(&session)
                .await
                .unwrap()
                .into_iter()
                .find(|p| p.name.eq_ignore_ascii_case(&var("HOUSEHOLD_PROFILE")))
                .unwrap();
            let page = session
                .request(
                    "v1/recommendations",
                    &[("profileId", &profile.id), ("limit", "20")],
                    None,
                )
                .await
                .unwrap();
            let items = cards(&db, &session, &choice, &page).unwrap();
            println!("Mapped {} household picks", items.len());
            assert!(!items.is_empty());
        });
    }
}
