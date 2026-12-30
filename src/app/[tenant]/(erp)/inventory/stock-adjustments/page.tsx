import { DocManager } from "@/components/docs";

export default function StockAdjustmentsPage() {
  return <DocManager docType="ADJ" title="Stock Adjustments" icon="🔧" showConvert={false} />;
}
