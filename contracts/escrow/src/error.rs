use cosmwasm_std::StdError;
use thiserror::Error;

#[derive(Error, Debug)]
pub enum ContractError {
    #[error("{0}")]
    Std(#[from] StdError),
    #[error("unauthorized: only the operator can do this")]
    Unauthorized,
    #[error("game {0} already exists")]
    GameExists(String),
    #[error("game {0} not found")]
    GameNotFound(String),
    #[error("game is not open for joining")]
    GameNotOpen,
    #[error("game is full")]
    GameFull,
    #[error("already joined")]
    AlreadyJoined,
    #[error("must send exactly {expected} {denom}")]
    WrongFunds { expected: String, denom: String },
    #[error("game is not settled or cancelled")]
    NotClaimable,
    #[error("nothing to claim")]
    NothingToClaim,
    #[error("already claimed")]
    AlreadyClaimed,
    #[error("payout sum {sum} != total deposits {total}")]
    PayoutMismatch { sum: String, total: String },
    #[error("game has players, cannot cancel after settlement")]
    CannotCancel,
    #[error("game has not expired yet (expires {expires_at})")]
    NotExpired { expires_at: String },
    #[error("buy_in must be > 0")]
    ZeroBuyIn,
    #[error("max_players must be between 2 and 9")]
    InvalidMaxPlayers,
    #[error("seed_hash must be 64 hex chars (sha256)")]
    InvalidSeedHash,
    #[error("game_id must be 1-64 chars")]
    InvalidGameId,
    #[error("payout address {0} is not a player in this game")]
    PayoutNotPlayer(String),
    #[error("duplicate payout address: {0}")]
    DuplicatePayout(String),
    #[error("seed_reveal does not match committed seed_hash")]
    SeedMismatch,
    #[error("cannot settle within {0} seconds of expiry")]
    TooCloseToExpiry(u64),
    #[error("All players must appear in payouts")]
    PayoutMissingPlayers,
}
