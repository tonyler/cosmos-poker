import { StargateClient } from '@cosmjs/stargate'

// Cosmos Hub mainnet constants.
export const COSMOS_HUB_CHAIN_ID = 'cosmoshub-4'
export const COSMOS_ADDRESS_PREFIX = 'cosmos'
export const ATOM_DENOM = 'uatom'

export async function connectCosmosHub(
  rpcUrl: string,
  expectedChainId = COSMOS_HUB_CHAIN_ID,
): Promise<StargateClient> {
  const client = await StargateClient.connect(rpcUrl)
  try {
    const chainId = await client.getChainId()
    if (chainId !== expectedChainId) {
      throw new Error(`Expected chain ${expectedChainId}, RPC reported ${chainId}`)
    }
    return client
  } catch (error) {
    client.disconnect()
    throw error
  }
}
