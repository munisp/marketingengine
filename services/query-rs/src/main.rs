mod query;

use std::{collections::HashMap, env, net::SocketAddr, sync::Arc, time::Duration};

use arrow::json::LineDelimitedWriter;
use axum::{
    Json, Router,
    body::Body,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use datafusion::execution::context::SessionContext;
use query::{QueryRequest, Table, build_query};
use tower_http::{timeout::TimeoutLayer, trace::TraceLayer};

struct AppState {
    context: SessionContext,
}

fn error_response(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

async fn health() -> Json<serde_json::Value> {
    Json(serde_json::json!({ "status": "ok", "engine": "datafusion", "format": "parquet" }))
}

async fn ready(State(state): State<Arc<AppState>>) -> Response {
    match state.context.catalog("datafusion") {
        Some(_) => StatusCode::OK.into_response(),
        None => error_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "DataFusion catalog unavailable",
        ),
    }
}

async fn execute(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<QueryRequest>,
) -> Response {
    let authorized_workspace = headers
        .get("x-workspace-id")
        .and_then(|value| value.to_str().ok());
    if authorized_workspace != Some(request.workspace_id.as_str()) {
        return error_response(
            StatusCode::FORBIDDEN,
            "Authorized workspace does not match query workspace",
        );
    }
    let sql = match build_query(&request) {
        Ok(value) => value,
        Err(message) => return error_response(StatusCode::BAD_REQUEST, message),
    };
    let frame = match state.context.sql(&sql).await {
        Ok(value) => value,
        Err(error) => return error_response(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()),
    };
    let batches = match frame.collect().await {
        Ok(value) => value,
        Err(error) => return error_response(StatusCode::UNPROCESSABLE_ENTITY, error.to_string()),
    };
    let references = batches.iter().collect::<Vec<_>>();
    let mut bytes = Vec::new();
    let mut writer = LineDelimitedWriter::new(&mut bytes);
    if let Err(error) = writer
        .write_batches(&references)
        .and_then(|_| writer.finish())
    {
        return error_response(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    }
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/x-ndjson")
        .header("x-query-engine", "datafusion")
        .body(Body::from(bytes))
        .unwrap_or_else(|_| {
            error_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                "response construction failed",
            )
        })
}

fn table_mappings() -> HashMap<String, String> {
    env::var("QUERY_TABLES").unwrap_or_else(|_| {
        "performance_daily=/data/performance_daily,revenue_events=/data/revenue_events,cost_events=/data/cost_events,geo_metrics=/data/geo_metrics".to_string()
    })
    .split(',')
    .filter_map(|entry| {
        let (name, path) = entry.split_once('=')?;
        Some((name.trim().to_string(), path.trim().to_string()))
    })
    .collect()
}

async fn register_tables(
    context: &SessionContext,
) -> Result<usize, datafusion::error::DataFusionError> {
    let mappings = table_mappings();
    let tables = [
        Table::PerformanceDaily,
        Table::RevenueEvents,
        Table::CostEvents,
        Table::GeoMetrics,
    ];
    let mut registered = 0;
    for table in tables {
        if let Some(path) = mappings.get(table.name()) {
            context
                .register_parquet(table.name(), path, Default::default())
                .await?;
            registered += 1;
        }
    }
    Ok(registered)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();
    let context = SessionContext::new();
    match register_tables(&context).await {
        Ok(0) => {
            tracing::error!("No Parquet tables configured; set QUERY_TABLES");
            std::process::exit(1);
        }
        Ok(count) => tracing::info!(count, "Registered Parquet fact tables"),
        Err(error) => {
            tracing::error!(%error, "Unable to register Parquet facts");
            std::process::exit(1);
        }
    }
    let state = Arc::new(AppState { context });
    let application = Router::new()
        .route("/healthz", get(health))
        .route("/readyz", get(ready))
        .route("/v1/analytics/query", post(execute))
        .layer(TimeoutLayer::with_status_code(
            StatusCode::REQUEST_TIMEOUT,
            Duration::from_secs(30),
        ))
        .layer(TraceLayer::new_for_http())
        .with_state(state);
    let address: SocketAddr = env::var("LISTEN_ADDRESS")
        .unwrap_or_else(|_| "0.0.0.0:8080".into())
        .parse()
        .expect("valid LISTEN_ADDRESS");
    let listener = tokio::net::TcpListener::bind(address)
        .await
        .expect("bind query service");
    axum::serve(listener, application)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .expect("serve query API");
}
