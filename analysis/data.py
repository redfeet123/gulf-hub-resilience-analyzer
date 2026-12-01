"""Load, cache, and clean OpenFlights airport and route data for Gulf hubs."""

from __future__ import annotations

import logging
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Final

import pandas as pd

logger = logging.getLogger(__name__)

GULF_HUBS: Final[frozenset[str]] = frozenset(
    {"DXB", "DWC", "AUH", "SHJ", "DOH", "JED", "RUH", "DMM", "MCT", "KWI", "BAH"}
)

RAW_DIR: Final[Path] = Path(__file__).resolve().parent / "raw"

OPENFLIGHTS_URLS: Final[dict[str, str]] = {
    "airports.dat": "https://raw.githubusercontent.com/jpatokal/openflights/master/data/airports.dat",
    "routes.dat": "https://raw.githubusercontent.com/jpatokal/openflights/master/data/routes.dat",
}

AIRPORT_COLUMNS: Final[list[str]] = [
    "airport_id",
    "name",
    "city",
    "country",
    "IATA",
    "icao",
    "lat",
    "lon",
    "altitude",
    "timezone",
    "dst",
    "tz_database_time_zone",
    "type",
    "data_source",
]

ROUTE_COLUMNS: Final[list[str]] = [
    "airline",
    "airline_id",
    "source",
    "source_id",
    "destination",
    "destination_id",
    "codeshare",
    "stops",
    "equipment",
]

AIRPORT_OUTPUT_COLUMNS: Final[list[str]] = [
    "IATA",
    "name",
    "city",
    "country",
    "lat",
    "lon",
]

ROUTE_DEDUP_COLUMNS: Final[list[str]] = [
    "source",
    "destination",
    "airline",
]

ROUTE_OUTPUT_COLUMNS: Final[list[str]] = [
    "source",
    "destination",
    "airline",
    "equipment",
]

EQUIPMENT_SEATS: Final[dict[str, int]] = {
    "388": 480, "380": 480,
    "744": 410, "748": 410, "747": 400,
    "77W": 350, "773": 350, "77L": 290, "772": 300, "777": 310,
    "35K": 330, "359": 305, "350": 305,
    "346": 340, "345": 280, "343": 265, "342": 250,
    "333": 290, "332": 260, "330": 275,
    "789": 280, "788": 245, "78X": 310, "787": 265,
    "764": 245, "763": 225, "762": 195, "767": 220,
    "321": 195, "32Q": 195, "32B": 195,
    "320": 165, "32N": 175, "319": 140, "318": 115,
    "739": 180, "73H": 170, "738": 170, "73G": 140, "737": 150, "7M8": 175,
    "753": 230, "752": 190,
    "E95": 115, "E90": 100, "E75": 80, "E70": 72,
    "CR9": 88, "CR7": 70, "CR2": 50, "CRJ": 70,
    "AT7": 70, "AT5": 48, "DH4": 76, "DH8": 50,
}


def estimate_seats(equipment: str | None) -> int:
    """Estimate seats per departure from an OpenFlights equipment code string."""
    if not equipment or not isinstance(equipment, str):
        return 150
    codes = [tok.strip().upper() for tok in equipment.split() if tok.strip()]
    if not codes:
        return 150
    values = [EQUIPMENT_SEATS.get(code, 150) for code in codes]
    return round(sum(values) / len(values))


def download_file(
    url: str,
    dest: Path,
    *,
    timeout: float = 30.0,
    max_retries: int = 3,
    backoff_base: float = 1.0,
) -> Path:
    """Download a file with retries and exponential backoff if not already cached.

    Args:
        url: Remote URL to fetch.
        dest: Local file path where the downloaded bytes are cached.
        timeout: Socket timeout in seconds per attempt.
        max_retries: Maximum number of download attempts.
        backoff_base: Base delay in seconds for exponential backoff.

    Returns:
        Path to the cached local file.
    """
    if dest.exists() and dest.stat().st_size > 0:
        logger.debug("Using cached file: %s", dest)
        return dest

    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest.with_suffix(f"{dest.suffix}.tmp")

    for attempt in range(1, max_retries + 1):
        try:
            logger.info("Downloading %s (attempt %d/%d)", url, attempt, max_retries)
            request = urllib.request.Request(
                url,
                headers={"User-Agent": "GulfHubResilienceAnalyzer/1.0"},
            )
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = response.read()
            tmp_path.write_bytes(data)
            tmp_path.replace(dest)
            logger.info("Saved %s (%d bytes)", dest, len(data))
            return dest
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            if tmp_path.exists():
                tmp_path.unlink(missing_ok=True)
            if attempt == max_retries:
                raise RuntimeError(
                    f"Failed to download {url} after {max_retries} attempts"
                ) from exc
            delay = backoff_base * (2 ** (attempt - 1))
            logger.warning(
                "Download failed (%s); retrying in %.1fs", exc, delay
            )
            time.sleep(delay)

    return dest


def ensure_raw_data(raw_dir: Path = RAW_DIR) -> tuple[Path, Path]:
    """Ensure airports.dat and routes.dat exist in the raw cache directory."""
    airports_path = download_file(
        OPENFLIGHTS_URLS["airports.dat"],
        raw_dir / "airports.dat",
    )
    routes_path = download_file(
        OPENFLIGHTS_URLS["routes.dat"],
        raw_dir / "routes.dat",
    )
    return airports_path, routes_path


def load_raw_airports(path: Path) -> pd.DataFrame:
    """Load and clean OpenFlights airports.dat."""
    df = pd.read_csv(
        path,
        header=None,
        names=AIRPORT_COLUMNS,
        na_values=["\\N"],
        keep_default_na=True,
        dtype={"IATA": "string", "name": "string", "city": "string", "country": "string"},
    )
    df = df.dropna(subset=["airport_id", "IATA", "lat", "lon"]).copy()
    df["IATA"] = df["IATA"].str.strip().str.upper()
    df = df[df["IATA"].str.len() == 3]
    df = df.drop_duplicates(subset=["IATA"], keep="first")
    df["lat"] = pd.to_numeric(df["lat"], errors="coerce")
    df["lon"] = pd.to_numeric(df["lon"], errors="coerce")
    df = df.dropna(subset=["lat", "lon"])
    return df[AIRPORT_OUTPUT_COLUMNS].reset_index(drop=True)


def load_raw_routes(path: Path) -> pd.DataFrame:
    """Load and clean OpenFlights routes.dat."""
    df = pd.read_csv(
        path,
        header=None,
        names=ROUTE_COLUMNS,
        na_values=["\\N"],
        keep_default_na=True,
        dtype={
            "airline": "string",
            "source": "string",
            "destination": "string",
            "equipment": "string",
        },
    )
    df = df.dropna(
        subset=[
            "airline",
            "airline_id",
            "source",
            "source_id",
            "destination",
            "destination_id",
        ]
    ).copy()
    df["source"] = df["source"].str.strip().str.upper()
    df["destination"] = df["destination"].str.strip().str.upper()
    df["airline"] = df["airline"].str.strip().str.upper()
    df["equipment"] = df["equipment"].fillna("").astype(str).str.strip()
    df = df[df["source"] != df["destination"]]
    df = df.drop_duplicates(subset=ROUTE_DEDUP_COLUMNS, keep="first")
    return df[ROUTE_OUTPUT_COLUMNS].reset_index(drop=True)


def load_global_network(
    raw_dir: Path = RAW_DIR,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Load all cleaned OpenFlights airports and routes with valid endpoints."""
    airports_path, routes_path = ensure_raw_data(raw_dir)
    airports_all = load_raw_airports(airports_path)
    routes_all = load_raw_routes(routes_path)

    valid_iatas = set(airports_all["IATA"])
    has_known_endpoints = (
        routes_all["source"].isin(valid_iatas)
        & routes_all["destination"].isin(valid_iatas)
    )
    routes = (
        routes_all[has_known_endpoints]
        .drop_duplicates(subset=ROUTE_DEDUP_COLUMNS, keep="first")
        .reset_index(drop=True)
    )
    active_iatas = set(routes["source"]) | set(routes["destination"])
    airports = (
        airports_all[airports_all["IATA"].isin(active_iatas)]
        .reset_index(drop=True)
    )
    return airports, routes


def load_gulf_network(
    raw_dir: Path = RAW_DIR,
    hubs: frozenset[str] = GULF_HUBS,
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Load Gulf-hub-connected airports and routes from OpenFlights data.

    Downloads raw files into ``raw_dir`` if missing, cleans null/missing IDs,
    deduplicates routes, and retains routes where either endpoint is in ``hubs``.

    Args:
        raw_dir: Directory used to cache ``airports.dat`` and ``routes.dat``.
        hubs: Set of Gulf hub IATA codes to filter routes by.

    Returns:
        Tuple of ``(airports_df, routes_df)`` with columns
        ``(IATA, name, city, country, lat, lon)`` and
        ``(source, destination, airline)``.
    """
    airports_path, routes_path = ensure_raw_data(raw_dir)
    airports_all = load_raw_airports(airports_path)
    routes_all = load_raw_routes(routes_path)

    valid_iatas = set(airports_all["IATA"])
    is_gulf_route = routes_all["source"].isin(hubs) | routes_all["destination"].isin(hubs)
    has_known_endpoints = (
        routes_all["source"].isin(valid_iatas)
        & routes_all["destination"].isin(valid_iatas)
    )
    routes = (
        routes_all[is_gulf_route & has_known_endpoints]
        .drop_duplicates(subset=ROUTE_DEDUP_COLUMNS, keep="first")
        .reset_index(drop=True)
    )

    active_iatas = set(routes["source"]) | set(routes["destination"])
    airports = (
        airports_all[airports_all["IATA"].isin(active_iatas)]
        .reset_index(drop=True)
    )

    logger.info(
        "Gulf network summary: %d airports, %d routes, %d airlines",
        len(airports),
        len(routes),
        routes["airline"].nunique(),
    )
    return airports, routes


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    load_gulf_network()

