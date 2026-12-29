// Desktop login contract. The SDK distributes TypeScript sources alongside
// its JS; keep its private compiler settings out of the application tests.
export function qqLogin(signal: AbortSignal, method: string,
  request: (url:string, init:RequestInit) => Promise<Response>): Promise<{
    image: string;
    poll(): Promise<'waiting' | 'confirm' | 'authorized' | 'expired' | 'refused' |
      { uid:string; name:string; cookie:Record<string,string> }>;
  }>;
