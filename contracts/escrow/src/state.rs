use cosmwasm_std::{Addr, Timestamp, Uint128};
use cw_storage_plus::{Item, Map};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Safety timeout: if operator doesn't settle/cancel within this window,
/// any player can self-refund. 4 hours is generous for a poker SNG.
pub const EXPIRY_SECONDS: u64 = 4 * 60 * 60;

/// Cannot settle a game within this many seconds of expiry to prevent
/// race between settlement and force-expire.
pub const SETTLE_BUFFER_SECONDS: u64 = 5 * 60;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct Config {
    pub operator: Addr,
    pub denom: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub enum GameStatus {
    Open,
    Settled,
    Cancelled,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, JsonSchema)]
pub struct Game {
    pub buy_in: Uint128,
    pub max_players: u32,
    pub players: Vec<Addr>,
    pub status: GameStatus,
    /// Set by operator after the poker game finishes.
    pub payouts: Vec<(Addr, Uint128)>,
    /// Players who already claimed their payout/refund.
    pub claimed: Vec<Addr>,
    /// Block time when the game was created.
    pub created_at: Timestamp,
    /// SHA-256 of the shuffle seed, committed at game creation (before cards dealt).
    pub seed_hash: String,
    /// The actual seed, revealed at settlement so anyone can verify the shuffle.
    pub seed_reveal: String,
}

pub const CONFIG: Item<Config> = Item::new("config");
pub const GAMES: Map<&str, Game> = Map::new("games");
