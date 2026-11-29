import type { RequestField } from '@/features/workspace/types'

export type Environment = {
  id: string
  name: string
  variables: (RequestField & { secret?: true; secretRef?: string })[]
}

export type EnvironmentSecretEdit = { environmentId: string; reference: string; value: string | null }
