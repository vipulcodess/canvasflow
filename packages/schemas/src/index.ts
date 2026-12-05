export type UIComponentType = "chart" | "table" | "card" | "diagram" | "code";

export interface UIComponentEvent {
  id: string;
  type: UIComponentType;
  title: string;
  props: Record<string, unknown>;
}
