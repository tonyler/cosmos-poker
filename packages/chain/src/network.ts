import { StargateClient } from '@cosmjs/stargate'

// Defaults for Cosmos Hub. Overridden by env to target CosmWasm chains (Neutron, etc.)
export const COSMOS_HUB_CHAIN_ID = 'cosmoshub-4'
export const COSMOS_ADDRESS_PREFIX = 'cosmos'
export const ATOM_DENOM = 'uatom'

export async function connectCosmosHub(rpcUrl: string, expectedChainId?: string): Promise<StargateClient> {
  const client = await StargateClient.connect(rpcUrl)
  if (!expectedChainId) return client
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
