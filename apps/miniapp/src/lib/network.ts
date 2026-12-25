// MEOW runs on Cosmos Hub only. The backend sits behind nginx at /poker/.
export const getApiBase = () => '/poker'
export const getWsUrl = () => `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/poker/ws`
export const getCoinDenom = () => 'ATOM'
