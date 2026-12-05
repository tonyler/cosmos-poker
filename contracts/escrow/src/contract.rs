use cosmwasm_std::{
    entry_point, to_json_binary, Addr, BankMsg, Binary, Coin, Deps, DepsMut, Env, MessageInfo,
    Response, StdResult, Uint128,
};
use sha2::{Sha256, Digest};

use crate::error::ContractError;
use crate::msg::*;
use crate::state::*;

#[entry_point]
pub fn instantiate(
    deps: DepsMut,
    _env: Env,
    _info: MessageInfo,
    msg: InstantiateMsg,
) -> Result<Response, ContractError> {
    let operator = deps.api.addr_validate(&msg.operator)?;
    CONFIG.save(deps.storage, &Config { operator, denom: msg.denom })?;
    Ok(Response::new().add_attribute("action", "instantiate"))
}

#[entry_point]
pub fn execute(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    msg: ExecuteMsg,
) -> Result<Response, ContractError> {
    match msg {
        ExecuteMsg::CreateGame { game_id, buy_in, max_players, seed_hash } => {
            exec_create_game(deps, env, info, game_id, buy_in, max_players, seed_hash)
        }
        ExecuteMsg::JoinGame { game_id } => exec_join_game(deps, info, game_id),
        ExecuteMsg::SettleGame { game_id, payouts, seed_reveal } => {
            exec_settle_game(deps, env, info, game_id, payouts, seed_reveal)
        }
        ExecuteMsg::CancelGame { game_id } => exec_cancel_game(deps, info, game_id),
        ExecuteMsg::Claim { game_id } => exec_claim(deps, info, game_id),
        ExecuteMsg::ForceExpire { game_id } => exec_force_expire(deps, env, info, game_id),
        ExecuteMsg::RotateOperator { new_operator } => exec_rotate_operator(deps, info, new_operator),
        ExecuteMsg::DeleteGame { game_id } => exec_delete_game(deps, info, game_id),
    }
}

fn only_operator(deps: Deps, info: &MessageInfo) -> Result<(), ContractError> {
    let config = CONFIG.load(deps.storage)?;
    if info.sender != config.operator {
        return Err(ContractError::Unauthorized);
    }
    Ok(())
}

fn validate_game_id(game_id: &str) -> Result<(), ContractError> {
    if game_id.is_empty() || game_id.len() > 64 {
        return Err(ContractError::InvalidGameId);
    }
    Ok(())
}

fn validate_seed_hash(seed_hash: &str) -> Result<(), ContractError> {
    if seed_hash.len() != 64 || hex::decode(seed_hash).is_err() {
        return Err(ContractError::InvalidSeedHash);
    }
    Ok(())
}

fn verify_seed(seed_reveal: &str, seed_hash: &str) -> Result<(), ContractError> {
    let hash = Sha256::digest(seed_reveal.as_bytes());
    let computed = hex::encode(hash);
    if computed != seed_hash {
        return Err(ContractError::SeedMismatch);
    }
    Ok(())
}

fn exec_create_game(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    game_id: String,
    buy_in: Uint128,
    max_players: u32,
    seed_hash: String,
) -> Result<Response, ContractError> {
    only_operator(deps.as_ref(), &info)?;
    validate_game_id(&game_id)?;

    if buy_in.is_zero() {
        return Err(ContractError::ZeroBuyIn);
    }
    if max_players < 2 || max_players > 9 {
        return Err(ContractError::InvalidMaxPlayers);
    }
    validate_seed_hash(&seed_hash)?;

    if GAMES.has(deps.storage, &game_id) {
        return Err(ContractError::GameExists(game_id));
    }
    GAMES.save(
        deps.storage,
        &game_id,
        &Game {
            buy_in,
            max_players,
            players: vec![],
            status: GameStatus::Open,
            payouts: vec![],
            claimed: vec![],
            created_at: env.block.time,
            seed_hash: seed_hash.clone(),
            seed_reveal: String::new(),
        },
    )?;
    Ok(Response::new()
        .add_attribute("action", "create_game")
        .add_attribute("game_id", game_id)
        .add_attribute("seed_hash", seed_hash))
}

fn exec_join_game(
    deps: DepsMut,
    info: MessageInfo,
    game_id: String,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    if game.status != GameStatus::Open {
        return Err(ContractError::GameNotOpen);
    }
    if game.players.len() as u32 >= game.max_players {
        return Err(ContractError::GameFull);
    }
    if game.players.contains(&info.sender) {
        return Err(ContractError::AlreadyJoined);
    }

    // Verify exact funds — single denom, exact amount
    let expected = Coin { denom: config.denom.clone(), amount: game.buy_in };
    let sent = info.funds.iter().find(|c| c.denom == config.denom);
    match sent {
        Some(coin) if coin.amount == expected.amount => {}
        _ => {
            return Err(ContractError::WrongFunds {
                expected: expected.amount.to_string(),
                denom: config.denom,
            });
        }
    }
    if info.funds.len() > 1 || (info.funds.len() == 1 && info.funds[0].denom != config.denom) {
        return Err(ContractError::WrongFunds {
            expected: expected.amount.to_string(),
            denom: config.denom,
        });
    }

    game.players.push(info.sender.clone());
    GAMES.save(deps.storage, &game_id, &game)?;

    Ok(Response::new()
        .add_attribute("action", "join_game")
        .add_attribute("game_id", &game_id)
        .add_attribute("player", info.sender)
        .add_attribute("player_count", game.players.len().to_string()))
}

fn exec_settle_game(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    game_id: String,
    payouts: Vec<PayoutEntry>,
    seed_reveal: String,
) -> Result<Response, ContractError> {
    only_operator(deps.as_ref(), &info)?;
    let mut game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    if game.status != GameStatus::Open {
        return Err(ContractError::GameNotOpen);
    }

    // Block settlement within SETTLE_BUFFER_SECONDS of expiry
    let expires_at = game.created_at.plus_seconds(EXPIRY_SECONDS);
    let buffer_start = expires_at.minus_seconds(SETTLE_BUFFER_SECONDS);
    if env.block.time >= buffer_start {
        return Err(ContractError::TooCloseToExpiry(SETTLE_BUFFER_SECONDS));
    }

    // Verify seed: sha256(seed_reveal) must match committed seed_hash
    verify_seed(&seed_reveal, &game.seed_hash)?;

    // Verify payout sum matches total deposits
    let player_count: u32 = game.players.len().try_into()
        .map_err(|_| ContractError::Std(cosmwasm_std::StdError::generic_err("player count overflow")))?;
    let total_deposited = game.buy_in * Uint128::from(player_count);
    let payout_sum: Uint128 = payouts.iter().map(|p| p.amount).sum();
    if payout_sum != total_deposited {
        return Err(ContractError::PayoutMismatch {
            sum: payout_sum.to_string(),
            total: total_deposited.to_string(),
        });
    }

    // Validate and deduplicate payout addresses — must be actual players
    let mut validated: Vec<(Addr, Uint128)> = Vec::with_capacity(payouts.len());
    let mut seen_addrs: Vec<Addr> = Vec::with_capacity(payouts.len());
    for entry in &payouts {
        let addr = deps.api.addr_validate(&entry.address)?;
        if !game.players.contains(&addr) {
            return Err(ContractError::PayoutNotPlayer(entry.address.clone()));
        }
        if seen_addrs.contains(&addr) {
            return Err(ContractError::DuplicatePayout(entry.address.clone()));
        }
        seen_addrs.push(addr.clone());
        validated.push((addr, entry.amount));
    }

    if seen_addrs.len() != game.players.len() {
        return Err(ContractError::PayoutMissingPlayers);
    }

    game.payouts = validated;
    game.status = GameStatus::Settled;
    game.seed_reveal = seed_reveal.clone();
    GAMES.save(deps.storage, &game_id, &game)?;

    Ok(Response::new()
        .add_attribute("action", "settle_game")
        .add_attribute("game_id", game_id)
        .add_attribute("seed_reveal", seed_reveal))
}

fn exec_cancel_game(
    deps: DepsMut,
    info: MessageInfo,
    game_id: String,
) -> Result<Response, ContractError> {
    only_operator(deps.as_ref(), &info)?;
    let mut game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    if game.status != GameStatus::Open {
        return Err(ContractError::CannotCancel);
    }

    game.status = GameStatus::Cancelled;
    GAMES.save(deps.storage, &game_id, &game)?;

    Ok(Response::new()
        .add_attribute("action", "cancel_game")
        .add_attribute("game_id", game_id))
}

/// Any player can call this after EXPIRY_SECONDS if the game is still Open.
/// Transitions to Cancelled so everyone can claim refunds.
fn exec_force_expire(
    deps: DepsMut,
    env: Env,
    info: MessageInfo,
    game_id: String,
) -> Result<Response, ContractError> {
    let mut game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    if !game.players.contains(&info.sender) {
        return Err(ContractError::Unauthorized);
    }

    if game.status != GameStatus::Open {
        return Err(ContractError::CannotCancel);
    }

    let expires_at = game.created_at.plus_seconds(EXPIRY_SECONDS);
    if env.block.time < expires_at {
        return Err(ContractError::NotExpired {
            expires_at: expires_at.to_string(),
        });
    }

    game.status = GameStatus::Cancelled;
    GAMES.save(deps.storage, &game_id, &game)?;

    Ok(Response::new()
        .add_attribute("action", "force_expire")
        .add_attribute("game_id", game_id))
}

fn exec_claim(
    deps: DepsMut,
    info: MessageInfo,
    game_id: String,
) -> Result<Response, ContractError> {
    let config = CONFIG.load(deps.storage)?;
    let mut game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    if game.claimed.contains(&info.sender) {
        return Err(ContractError::AlreadyClaimed);
    }

    let amount = match game.status {
        GameStatus::Settled => {
            game.payouts
                .iter()
                .find(|(addr, _)| *addr == info.sender)
                .map(|(_, amt)| *amt)
                .unwrap_or(Uint128::zero())
        }
        GameStatus::Cancelled => {
            if game.players.contains(&info.sender) {
                game.buy_in
            } else {
                Uint128::zero()
            }
        }
        GameStatus::Open => return Err(ContractError::NotClaimable),
    };

    if amount.is_zero() {
        return Err(ContractError::NothingToClaim);
    }

    game.claimed.push(info.sender.clone());
    GAMES.save(deps.storage, &game_id, &game)?;

    let send = BankMsg::Send {
        to_address: info.sender.to_string(),
        amount: vec![Coin { denom: config.denom, amount }],
    };

    Ok(Response::new()
        .add_message(send)
        .add_attribute("action", "claim")
        .add_attribute("game_id", game_id)
        .add_attribute("player", info.sender)
        .add_attribute("amount", amount))
}

/// Operator can rotate to a new operator address.
fn exec_rotate_operator(
    deps: DepsMut,
    info: MessageInfo,
    new_operator: String,
) -> Result<Response, ContractError> {
    only_operator(deps.as_ref(), &info)?;
    let new_addr = deps.api.addr_validate(&new_operator)?;
    let mut config = CONFIG.load(deps.storage)?;
    config.operator = new_addr;
    CONFIG.save(deps.storage, &config)?;
    Ok(Response::new()
        .add_attribute("action", "rotate_operator")
        .add_attribute("new_operator", new_operator))
}

/// Operator can delete a game after all claims are done (cleanup storage).
fn exec_delete_game(
    deps: DepsMut,
    info: MessageInfo,
    game_id: String,
) -> Result<Response, ContractError> {
    only_operator(deps.as_ref(), &info)?;
    let game = GAMES
        .may_load(deps.storage, &game_id)?
        .ok_or_else(|| ContractError::GameNotFound(game_id.clone()))?;

    // Only allow deletion of settled/cancelled games where all funds are claimed
    match game.status {
        GameStatus::Open => return Err(ContractError::GameNotOpen),
        GameStatus::Settled => {
            // All payout recipients must have claimed
            let all_claimed = game.payouts.iter()
                .filter(|(_, amt)| !amt.is_zero())
                .all(|(addr, _)| game.claimed.contains(addr));
            if !all_claimed {
                return Err(ContractError::NotClaimable);
            }
        }
        GameStatus::Cancelled => {
            // All players must have claimed their refund
            let all_claimed = game.players.iter().all(|p| game.claimed.contains(p));
            if !all_claimed {
                return Err(ContractError::NotClaimable);
            }
        }
    }

    GAMES.remove(deps.storage, &game_id);

    Ok(Response::new()
        .add_attribute("action", "delete_game")
        .add_attribute("game_id", game_id))
}

#[entry_point]
pub fn query(deps: Deps, _env: Env, msg: QueryMsg) -> StdResult<Binary> {
    match msg {
        QueryMsg::Config {} => {
            let config = CONFIG.load(deps.storage)?;
            to_json_binary(&ConfigResponse {
                operator: config.operator.to_string(),
                denom: config.denom,
            })
        }
        QueryMsg::Game { game_id } => {
            let game = GAMES.load(deps.storage, &game_id)?;
            let expires_at = game.created_at.plus_seconds(EXPIRY_SECONDS);
            to_json_binary(&GameResponse {
                buy_in: game.buy_in,
                max_players: game.max_players,
                player_count: game.players.len() as u32,
                players: game.players.iter().map(|a| a.to_string()).collect(),
                status: match game.status {
                    GameStatus::Open => "open",
                    GameStatus::Settled => "settled",
                    GameStatus::Cancelled => "cancelled",
                }
                .to_string(),
                payouts: game
                    .payouts
                    .iter()
                    .map(|(addr, amt)| PayoutEntry {
                        address: addr.to_string(),
                        amount: *amt,
                    })
                    .collect(),
                seed_hash: game.seed_hash,
                seed_reveal: game.seed_reveal,
                created_at: game.created_at.seconds(),
                expires_at: expires_at.seconds(),
            })
        }
        QueryMsg::Claimable { game_id, player } => {
            let game = GAMES.load(deps.storage, &game_id)?;
            let addr = deps.api.addr_validate(&player)?;
            let claimed = game.claimed.contains(&addr);
            let amount = if claimed {
                Uint128::zero()
            } else {
                match game.status {
                    GameStatus::Settled => game
                        .payouts
                        .iter()
                        .find(|(a, _)| *a == addr)
                        .map(|(_, amt)| *amt)
                        .unwrap_or(Uint128::zero()),
                    GameStatus::Cancelled if game.players.contains(&addr) => game.buy_in,
                    _ => Uint128::zero(),
                }
            };
            to_json_binary(&ClaimableResponse { amount, claimed })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cosmwasm_std::testing::{mock_dependencies, mock_env, mock_info};
    use cosmwasm_std::coins;
    use sha2::{Sha256, Digest};

    const OPERATOR: &str = "operator";
    const DENOM: &str = "uatom";

    fn setup(deps: DepsMut) {
        instantiate(
            deps,
            mock_env(),
            mock_info("deployer", &[]),
            InstantiateMsg { operator: OPERATOR.into(), denom: DENOM.into() },
        )
        .unwrap();
    }

    /// Helper: produce (seed, sha256_hex) pair for tests.
    fn make_seed(seed: &str) -> (String, String) {
        let hash = Sha256::digest(seed.as_bytes());
        (seed.to_string(), hex::encode(hash))
    }

    #[test]
    fn full_lifecycle() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (seed, seed_hash) = make_seed("test_seed_lifecycle");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g1".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash: seed_hash.clone(),
            },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g1".into() },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g1".into() },
        )
        .unwrap();

        // Full: rejected
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("charlie", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g1".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::GameFull));

        // Settle with valid seed reveal
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "g1".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1500) },
                    PayoutEntry { address: "bob".into(), amount: Uint128::new(500) },
                ],
                seed_reveal: seed,
            },
        )
        .unwrap();

        // Alice claims
        let res = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "g1".into() },
        )
        .unwrap();
        assert_eq!(res.messages.len(), 1);

        // Double-claim rejected
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "g1".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::AlreadyClaimed));
    }

    #[test]
    fn cancel_and_refund() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("cancel_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g2".into(),
                buy_in: Uint128::new(500),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(500, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g2".into() },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CancelGame { game_id: "g2".into() },
        )
        .unwrap();

        let res = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "g2".into() },
        )
        .unwrap();
        assert_eq!(res.messages.len(), 1);
    }

    #[test]
    fn force_expire_before_timeout_fails() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("expire_seed_early");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g5".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g5".into() },
        )
        .unwrap();

        // Too early
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::ForceExpire { game_id: "g5".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::NotExpired { .. }));
    }

    #[test]
    fn force_expire_after_timeout_works() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("expire_seed_late");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g6".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g6".into() },
        )
        .unwrap();

        // Fast-forward past expiry
        let mut env = mock_env();
        env.block.time = env.block.time.plus_seconds(EXPIRY_SECONDS + 1);

        execute(
            deps.as_mut(),
            env,
            mock_info("alice", &[]),
            ExecuteMsg::ForceExpire { game_id: "g6".into() },
        )
        .unwrap();

        // Now alice can claim refund
        let res = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "g6".into() },
        )
        .unwrap();
        assert_eq!(res.messages.len(), 1);
    }

    #[test]
    fn wrong_funds_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("funds_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g3".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();

        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(999, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g3".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::WrongFunds { .. }));
    }

    #[test]
    fn payout_mismatch_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (seed, seed_hash) = make_seed("mismatch_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g4".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g4".into() },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g4".into() },
        )
        .unwrap();

        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "g4".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1000) },
                ],
                seed_reveal: seed,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::PayoutMismatch { .. }));
    }

    #[test]
    fn seed_mismatch_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("real_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g7".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g7".into() },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g7".into() },
        )
        .unwrap();

        // Wrong seed
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "g7".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1500) },
                    PayoutEntry { address: "bob".into(), amount: Uint128::new(500) },
                ],
                seed_reveal: "wrong_seed".into(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::SeedMismatch));
    }

    #[test]
    fn payout_non_player_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (seed, seed_hash) = make_seed("nonplayer_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g8".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g8".into() },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g8".into() },
        )
        .unwrap();

        // Pay to "charlie" who never joined
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "g8".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1000) },
                    PayoutEntry { address: "charlie".into(), amount: Uint128::new(1000) },
                ],
                seed_reveal: seed,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::PayoutNotPlayer(_)));
    }

    #[test]
    fn duplicate_payout_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (seed, seed_hash) = make_seed("dup_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g9".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g9".into() },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "g9".into() },
        )
        .unwrap();

        // Duplicate alice
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "g9".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1000) },
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1000) },
                ],
                seed_reveal: seed,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::DuplicatePayout(_)));
    }

    #[test]
    fn invalid_inputs_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        // Zero buy-in
        let (_, seed_hash) = make_seed("input_seed");
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g10".into(),
                buy_in: Uint128::zero(),
                max_players: 2,
                seed_hash: seed_hash.clone(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::ZeroBuyIn));

        // max_players too low
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g10".into(),
                buy_in: Uint128::new(1000),
                max_players: 1,
                seed_hash: seed_hash.clone(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::InvalidMaxPlayers));

        // max_players too high
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g10".into(),
                buy_in: Uint128::new(1000),
                max_players: 10,
                seed_hash: seed_hash.clone(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::InvalidMaxPlayers));

        // Bad seed_hash (not 64 hex)
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "g10".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash: "tooshort".into(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::InvalidSeedHash));

        // game_id too long
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "a".repeat(65),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::InvalidGameId));
    }

    #[test]
    fn rotate_operator() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        // Non-operator cannot rotate
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::RotateOperator { new_operator: "alice".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::Unauthorized));

        // Operator can rotate
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::RotateOperator { new_operator: "new_op".into() },
        )
        .unwrap();

        // Old operator is now unauthorized
        let (_, seed_hash) = make_seed("rotate_seed");
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "rg".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash: seed_hash.clone(),
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::Unauthorized));

        // New operator works
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("new_op", &[]),
            ExecuteMsg::CreateGame {
                game_id: "rg".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
    }

    #[test]
    fn delete_game_after_all_claimed() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (_, seed_hash) = make_seed("delete_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "del".into(),
                buy_in: Uint128::new(500),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(500, DENOM)),
            ExecuteMsg::JoinGame { game_id: "del".into() },
        )
        .unwrap();

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CancelGame { game_id: "del".into() },
        )
        .unwrap();

        // Can't delete before all claimed
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::DeleteGame { game_id: "del".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::NotClaimable));

        // Alice claims
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "del".into() },
        )
        .unwrap();

        // Now delete works
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::DeleteGame { game_id: "del".into() },
        )
        .unwrap();

        // Game is gone
        let err = execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &[]),
            ExecuteMsg::Claim { game_id: "del".into() },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::GameNotFound(_)));
    }

    #[test]
    fn settle_too_close_to_expiry_rejected() {
        let mut deps = mock_dependencies();
        setup(deps.as_mut());

        let (seed, seed_hash) = make_seed("expiry_buffer_seed");

        execute(
            deps.as_mut(),
            mock_env(),
            mock_info(OPERATOR, &[]),
            ExecuteMsg::CreateGame {
                game_id: "gb".into(),
                buy_in: Uint128::new(1000),
                max_players: 2,
                seed_hash,
            },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("alice", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "gb".into() },
        )
        .unwrap();
        execute(
            deps.as_mut(),
            mock_env(),
            mock_info("bob", &coins(1000, DENOM)),
            ExecuteMsg::JoinGame { game_id: "gb".into() },
        )
        .unwrap();

        // Fast-forward to within buffer zone (4 hours - 4 minutes = too close)
        let mut env = mock_env();
        env.block.time = env.block.time.plus_seconds(EXPIRY_SECONDS - 60);

        let err = execute(
            deps.as_mut(),
            env,
            mock_info(OPERATOR, &[]),
            ExecuteMsg::SettleGame {
                game_id: "gb".into(),
                payouts: vec![
                    PayoutEntry { address: "alice".into(), amount: Uint128::new(1500) },
                    PayoutEntry { address: "bob".into(), amount: Uint128::new(500) },
                ],
                seed_reveal: seed,
            },
        )
        .unwrap_err();
        assert!(matches!(err, ContractError::TooCloseToExpiry(_)));
    }
}
