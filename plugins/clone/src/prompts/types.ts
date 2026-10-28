/** 提示词分块模板：defaults（轴默认值）+ blocks（按 order 拼）+ choices（轴取值 → 文案） */
export type PromptBlock =
  | { id: string; order: number; fixed: string }
  | { id: string; order: number; axis: string }
  | { id: string; order: number; slot: string }

export interface PromptTemplate {
  id: string
  /** 轴默认值：轴名 → 取值 */
  defaults: Record<string, string>
  blocks: PromptBlock[]
  /** 轴名 → 取值 → 文案 */
  choices: Record<string, Record<string, string>>
}
