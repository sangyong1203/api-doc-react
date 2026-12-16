import { useState } from 'react'
import type { Environment, EnvironmentSecretEdit } from '@/features/environments/types'
import type { WorkspaceCommit, WorkspaceSnapshot } from '@/types/desktopData'
import type { useWorkspaceTreePersistence } from '@/features/workspace/persistence/useWorkspaceTreePersistence'

type WorkspaceEnvironmentsOptions = Pick<ReturnType<typeof useWorkspaceTreePersistence>, 'persistTree' | 'hasEnvironmentSave' | 'treePending'> & {
  getSnapshot: () => WorkspaceSnapshot | undefined
}

/** 공유 환경 파일과 작업 공간 세션에만 남는 비밀값을 관리합니다. */
export function useWorkspaceEnvironments({ getSnapshot, persistTree, hasEnvironmentSave, treePending }: WorkspaceEnvironmentsOptions) {
  const [activeEnvironment, setActiveEnvironment] = useState<Environment>()
  const [environmentSecrets, setEnvironmentSecrets] = useState<ReadonlyMap<string, string>>(() => new Map())

  const hasSecret = (environmentId: string, reference: string) => environmentSecrets.has(`${environmentId}:${reference}`)
  const lookupEnvironmentSecret = (environmentId: string, reference: string) => environmentSecrets.get(`${environmentId}:${reference}`)
  const lookupSecret = (reference: string) => activeEnvironment && lookupEnvironmentSecret(activeEnvironment.id, reference)

  /** 현재 환경에 남아 있는 참조만 유지하고, 전달된 세션 비밀값 편집을 적용합니다. */
  function retainEnvironmentSecrets(environments: Environment[], edits: EnvironmentSecretEdit[] = []) {
    const references = new Set(environments.flatMap(environment => environment.variables
      .filter(variable => variable.secretRef).map(variable => `${environment.id}:${variable.secretRef}`)))
    setEnvironmentSecrets(current => {
      const next = new Map([...current].filter(([reference]) => references.has(reference)))
      for (const edit of edits) {
        const key = `${edit.environmentId}:${edit.reference}`
        if (!references.has(key)) { continue }
        if (edit.value === null) { next.delete(key) }
        else { next.set(key, edit.value) }
      }
      return next
    })
  }

  async function saveEnvironments(environments: Environment[], edits: EnvironmentSecretEdit[]): Promise<string | null> {
    // 같은 환경 저장이 미확정이면 디스크에 다시 쓰기 전에 최초 작업 결과만 조회합니다.
    if (hasEnvironmentSave() && treePending) {
      const error = await persistTree()
      if (!error) { retainEnvironmentSecrets(environments, edits) }
      return error
    }
    const snapshot = getSnapshot()
    if (!snapshot) { return '작업 폴더를 열어 주세요.' }
    const current = new Map(snapshot.environments.map(item => [item.id, item]))
    const ids = environments.map(environment => environment.id)
    const changes: WorkspaceCommit['changes'] = []
    for (const environment of environments) {
      const document = current.get(environment.id)
      const original = document ? JSON.parse(document.json) as { name: string; variables: Array<{ id: string; name: string; enabled: boolean; value?: string; secretRef?: string }> } : undefined
      // 공유 파일에는 비밀값 대신 참조만 저장하고, 기존 변수의 참조를 유지합니다.
      const secrets = new Map(original?.variables.map(variable => [variable.id, variable.secretRef]))
      const variables = environment.variables.map(({ id, name, enabled, value, secretRef: proposed }) => {
        const secretRef = secrets.get(id) ?? proposed
        return { id, name, enabled, ...(secretRef ? { secretRef } : { value }) }
      })
      const json = JSON.stringify({ formatVersion: 1, id: environment.id, name: environment.name, variables })
      const unchanged = original?.name === environment.name && original.variables.length === variables.length
        && variables.every((variable, index) => {
          const previous = original.variables[index]
          return previous.id === variable.id && previous.name === variable.name && previous.enabled === variable.enabled
            && ('secretRef' in variable ? previous.secretRef === variable.secretRef : previous.value === variable.value)
        })
      if (!unchanged) {
        changes.push({ action: 'put', kind: 'environment', id: environment.id, expectedHash: document?.hash ?? null, json })
      }
      current.delete(environment.id)
    }
    for (const document of current.values()) {
      changes.push({ action: 'delete', kind: 'environment', id: document.id, expectedHash: document.hash })
    }
    const manifest = JSON.parse(snapshot.workspace.json) as { environmentIds: string[] }
    const error = changes.length || JSON.stringify(ids) !== JSON.stringify(manifest.environmentIds)
      ? await persistTree(undefined, undefined, undefined, { ids, changes }) : null
    // 공유 변경이 확인됐거나 비밀값만 바뀐 경우에 세션에 실제 값을 반영합니다.
    if (!error) { retainEnvironmentSecrets(environments, edits) }
    return error
  }

  return { activeEnvironment, setActiveEnvironment, hasSecret, lookupSecret, lookupEnvironmentSecret, retainEnvironmentSecrets, saveEnvironments }
}
