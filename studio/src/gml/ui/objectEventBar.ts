import { createContext, type ComponentType } from 'react'
import type { ResourceProps } from './Resources'

// A host can provide its own object-event picker without replacing shader tabs.
export const ObjectEventBarContext = createContext<ComponentType<ResourceProps> | null>(null)
