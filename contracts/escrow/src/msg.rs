use cosmwasm_std::Uint128;
use cosmwasm_schema::{cw_serde, QueryResponses};

#[cw_serde]
pub struct InstantiateMsg {
    /// The poker server address that can create/settle/cancel games.
    pub operator: String,
    /// Token denom accepted for buy-ins (e.g. "uatom").
    pub denom: String,
}

#[cw_serde]
pub enum ExecuteMsg {
    /// Operator creates a new game. Players can then join.
    CreateGame {
        game_id: String,
        buy_in: Uint128,
        max_players: u32,
        /// SHA-256 hex of the shuffle seed (committed before cards are dealt).
        seed_hash: String,
    },
    /// Player joins by sending exactly `buy_in` funds with this message.
    JoinGame { game_id: String },
    /// Operator posts final results. sum(payouts) must == buy_in * player_count.
    SettleGame {
        game_id: String,
        payouts: Vec<PayoutEntry>,
        /// The actual shuffle seed — anyone can verify sha256(seed_reveal) == seed_hash.
        seed_reveal: String,
    },
    /// Operator cancels an open game. Players can claim refunds.
    CancelGame { game_id: String },
    /// Player claims their payout (settled) or refund (cancelled/expired).
    Claim { game_id: String },
    /// Any player can call this after the expiry timeout if operator never settled.
    /// Transitions game to Cancelled so all players can claim refunds.
    ForceExpire { game_id: String },
    /// Operator rotates to a new operator address.
    RotateOperator { new_operator: String },
    /// Operator deletes a fully-claimed game to free storage.
    DeleteGame { game_id: String },
}

#[cw_serde]
pub struct PayoutEntry {
    pub address: String,
    pub amount: Uint128,
}

#[cw_serde]
#[derive(QueryResponses)]
pub enum QueryMsg {
    #[returns(ConfigResponse)]
    Config {},
    #[returns(GameResponse)]
    Game { game_id: String },
    #[returns(ClaimableResponse)]
    Claimable { game_id: String, player: String },
}

#[cw_serde]
pub struct ConfigResponse {
    pub operator: String,
    pub denom: String,
}

#[cw_serde]
pub struct GameResponse {
    pub buy_in: Uint128,
    pub max_players: u32,
    pub player_count: u32,
    pub players: Vec<String>,
    pub status: String,
    pub payouts: Vec<PayoutEntry>,
    pub seed_hash: String,
    pub seed_reveal: String,
    pub created_at: u64,
    pub expires_at: u64,
}

#[cw_serde]
pub struct ClaimableResponse {
    pub amount: Uint128,
    pub claimed: bool,
}
