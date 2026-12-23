import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { SearchBenchmarkService } from './search-benchmark.service';

/**
 * CLI SCRIPT CHẠY THỰC NGHIỆM HYBRID SEARCH TRỰC TIẾP TRÊN POSTGRESQL + MINILM THẬT
 * ----------------------------------------------------------------------------------
 * Cách chạy: npm run benchmark:real
 * Quy trình thực nghiệm chuẩn khoa học (50 truy vấn gán nhãn tách đôi 25 DEV / 25 TEST):
 * 1. Tập Điều chỉnh (DEV - 25 câu): Quét tỷ lệ Alpha & ngưỡng minScore để chốt cấu hình (70-30, minScore=0.30).
 * 2. Tập Kiểm thử độc lập (TEST - 25 câu): Đối sánh khách quan Pure FTS vs Pure AI vs Hybrid 70-30 (Cosine/L2/Adaptive).
 * 3. Tập Tổng hợp (ALL - 50 câu): Kiểm tra độ ổn định tổng thể trên toàn bộ 50 truy vấn.
 */
async function runRealBenchmark() {
  console.log(
    '\n🚀 Đang khởi động NestJS ApplicationContext (PostgreSQL + MiniLM-L12-v2)...',
  );
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const benchmarkService = app.get(SearchBenchmarkService);

    const printProofTables = (title: string, proof: any) => {
      console.log(
        '\n====================================================================================',
      );
      console.log(title);
      console.log(
        '====================================================================================',
      );
      console.table(
        proof.comparisons.map((c: any) => ({
          'Chiến lược': c.id,
          'Tỷ lệ AI-FTS': `${Math.round(c.alpha * 100)}-${Math.round(c.ftsWeight * 100)}`,
          Metric: c.distanceMetric,
          Pass: c.totalPassed,
          'Hit@5': c.overallIrMetrics.hitAt5,
          'MRR@5': c.overallIrMetrics.mrrAt5,
          'NDCG@5': c.overallIrMetrics.ndcgAt5,
          TNR: c.overallIrMetrics.tnr,
          Composite: c.overallIrMetrics.compositeIrScore,
          'Avg(ms)': c.overallIrMetrics.avgLatencyMs,
        })),
      );

      console.log(
        `\n📋 PHÂN RÃ HIỆU NĂNG THEO 5 NHÓM (${proof.split} - ${proof.totalTestCases} TEST CASES):`,
      );
      console.table(
        proof.comparisons.map((c: any) => ({
          'Chiến lược': c.id,
          'G1 Exact (NDCG@5)': `${c.groupBreakdown.g1Exact.passed} (${c.groupBreakdown.g1Exact.ndcgAt5})`,
          'G2 Semantic (Hit@5)': `${c.groupBreakdown.g2Semantic.passed} (${c.groupBreakdown.g2Semantic.hitAt5})`,
          'G3 Không dấu (Hit@5)': `${c.groupBreakdown.g3Typo.passed} (${c.groupBreakdown.g3Typo.hitAt5})`,
          'G4 Neg (TNR)': `${c.groupBreakdown.g4Negative.passed} (${c.groupBreakdown.g4Negative.tnr})`,
          'G5 Lexical (NDCG@5)': `${c.groupBreakdown.g5LexicalEdge.passed} (${c.groupBreakdown.g5LexicalEdge.ndcgAt5})`,
        })),
      );

      console.log(
        `\n🏆 CHIẾN LƯỢC TỐI ƯU NHẤT (${proof.split}): ${proof.winner.label} (Composite IR = ${proof.winner.overallIrMetrics.compositeIrScore})`,
      );
    };

    // 1. TẬP ĐIỀU CHỈNH (DEV - 25 CÂU): Quét Alpha & minScore để chọn siêu tham số
    console.log(
      '\n====================================================================================',
    );
    console.log(
      '📊 1. TẬP ĐIỀU CHỈNH (DEV - 25 CÂU): QUÉT TỶ LỆ ALPHA (0% -> 100% AI, ADAPTIVE)',
    );
    console.log(
      '====================================================================================',
    );
    const devTuning = await benchmarkService.runIrParameterTuningExperiment(
      'B',
      {
        alphas: [0.0, 0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 1.0],
        thresholds: [0.55, 0.6, 0.65, 0.7, 0.75],
        minScores: [0.2, 0.25, 0.3],
        normalizeScore: true,
        split: 'DEV',
      },
    );

    console.table(
      devTuning.sweeps.ratioSweep.map((r: any) => ({
        'Tỷ lệ': r.ratioLabel,
        'Hit@5': r.hitAt5,
        'MRR@5': r.mrrAt5,
        'NDCG@5': r.ndcgAt5,
        TNR: r.tnr,
        Composite: r.compositeIrScore,
        'Avg(ms)': r.avgLatencyMs,
      })),
    );

    console.log(
      '\n📊 1B. TẬP ĐIỀU CHỈNH (DEV - 25 CÂU): QUÉT NGƯỠNG MINSCORE (0.15 -> 0.40, HYBRID 70-30 ADAPTIVE)',
    );
    const minScoreRows: any[] = [];
    for (const ms of [0.15, 0.2, 0.25, 0.3, 0.35, 0.4]) {
      const s = await benchmarkService.runBenchmark(
        'B',
        {
          alpha: 0.7,
          threshold: 0.65,
          minScore: ms,
          normalizeScore: true,
          distanceMetric: 'ADAPTIVE',
          split: 'DEV',
        },
        true,
      );
      minScoreRows.push({
        minScore: ms,
        Pass: `${s.metrics.totalPassed}/${s.totalQueries}`,
        'Hit@5': s.irMetrics.hitAt5,
        'MRR@5': s.irMetrics.mrrAt5,
        'NDCG@5': s.irMetrics.ndcgAt5,
        TNR: s.irMetrics.tnr,
        Composite: s.irMetrics.compositeIrScore,
        'Avg(ms)': s.irMetrics.avgLatencyMs,
      });
    }
    console.table(minScoreRows);

    // 2. TẬP KIỂM THỬ ĐỘC LẬP (TEST - 25 CÂU): Đánh giá khách quan với cấu hình đã chốt
    const testProof =
      await benchmarkService.runHybridVsTraditionalProofExperiment({
        threshold: 0.65,
        minScore: 0.3,
        normalizeScore: true,
        split: 'TEST',
      });
    printProofTables(
      '📊 2. TẬP KIỂM THỬ ĐỘC LẬP (TEST - 25 CÂU): TRUYỀN THỐNG VS HYBRID 70-30 & DUAL-ADAPTIVE',
      testProof,
    );

    // 3. TẬP TỔNG HỢP (ALL - 50 CÂU): Kiểm tra độ ổn định tổng thể
    const allProof =
      await benchmarkService.runHybridVsTraditionalProofExperiment({
        threshold: 0.65,
        minScore: 0.3,
        normalizeScore: true,
        split: 'ALL',
      });
    printProofTables(
      '📊 3. TỔNG HỢP TOÀN BỘ (ALL - 50 CÂU): TRUYỀN THỐNG VS HYBRID 70-30 & DUAL-ADAPTIVE',
      allProof,
    );
  } finally {
    await app.close();
    process.exit(0);
  }
}

runRealBenchmark().catch((err) => {
  console.error('❌ Lỗi khi chạy Real DB Benchmark:', err?.message || err);
  process.exit(1);
});
