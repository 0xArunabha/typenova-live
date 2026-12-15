import { createContext, useContext, type ReactNode } from 'react';
import { useSmartEngineConfigCore, type SmartEngineConfig } from '@/hooks/useSmartEngineConfig';

export const SmartEngineContext = createContext<SmartEngineConfig | null>(null);

export function SmartEngineProvider({ children }: { children: ReactNode }) {
  const value = useSmartEngineConfigCore();
  return (
    <SmartEngineContext.Provider value={value}>
      {children}
    </SmartEngineContext.Provider>
  );
}

export function useOptionalSmartEngineConfig(): SmartEngineConfig | null {
  return useContext(SmartEngineContext);
}
