import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../../app.module';
import { SearchBenchmarkService } from './search-benchmark.service';

/**
 * CLI SCRIPT CHẠY THỰC NGHIỆM HYBRID SEARCH TRỰC TIẾP TRÊN POSTGRESQL + MINILM THẬT
 * ----------------------------------------------------------------------------------
 * Cách chạy: npm run benchmark:real
 * Chức năng:
 * 1. Kết nối NestJS ApplicationContext + PostgreSQL (pgvector) + MiniLM-L12-v2 thật.
 * 2. Chạy đối sánh 5 chiến lược trên 30 Test Cases (Thuần FTS vs Thuần AI vs Hybrid 70-30 Cosine/L2/Dual-Adaptive).
 * 3. Quét tỷ lệ Alpha Sweep (0.0 -> 1.0) và in bảng số liệu + độ trễ thực tế (Avg / P95 Latency ms).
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

    console.log(
      '\n====================================================================================',
    );
    console.log(
      '📊 1. THỰC NGHIỆM CHỨNG MINH: TRUYỀN THỐNG (FTS / AI) VS HYBRID 70-30 & DUAL-ADAPTIVE',
    );
    console.log(
      '====================================================================================',
    );
    const proof = await benchmarkService.runHybridVsTraditionalProofExperiment({
      threshold: 0.65,
      minScore: 0.3,
      normalizeScore: true,
    });

    console.table(
      proof.comparisons.map((c: any) => ({
        'Chiến lược': c.id,
        'Tỷ lệ AI-FTS': `${Math.round(c.alpha * 100)}-${Math.round(c.ftsWeight * 100)}`,
        Metric: c.distanceMetric,
        Pass: c.totalPassed,
        'Hit@1': c.overallIrMetrics.hitAt1,
        'Hit@5': c.overallIrMetrics.hitAt5,
        'MRR@5': c.overallIrMetrics.mrrAt5,
        'NDCG@5': c.overallIrMetrics.ndcgAt5,
        'Recall@5': c.overallIrMetrics.recallAt5,
        TNR: c.overallIrMetrics.tnr,
        Composite: c.overallIrMetrics.compositeIrScore,
        'Avg(ms)': c.overallIrMetrics.avgLatencyMs,
        'P95(ms)': c.overallIrMetrics.p95LatencyMs,
      })),
    );

    console.log('\n📋 PHÂN RÃ HIỆU NĂNG THEO 5 NHÓM TRUY VẤN (30 TEST CASES):');
    console.table(
      proof.comparisons.map((c: any) => ({
        'Chiến lược': c.id,
        'G1 Exact (NDCG)': `${c.groupBreakdown.g1Exact.passed} (${c.groupBreakdown.g1Exact.ndcgAt5})`,
        'G2 Semantic (Rec@5)': `${c.groupBreakdown.g2Semantic.passed} (${c.groupBreakdown.g2Semantic.recallAt5})`,
        'G3 Typo (Hit@5)': `${c.groupBreakdown.g3Typo.passed} (${c.groupBreakdown.g3Typo.hitAt5})`,
        'G4 Neg (TNR)': `${c.groupBreakdown.g4Negative.passed} (${c.groupBreakdown.g4Negative.tnr})`,
        'G5 Lexical (NDCG)': `${c.groupBreakdown.g5LexicalEdge.passed} (${c.groupBreakdown.g5LexicalEdge.ndcgAt5})`,
      })),
    );

    console.log(
      `\n🏆 CHIẾN LƯỢC TỐI ƯU NHẤT: ${proof.winner.label} (Composite IR = ${proof.winner.overallIrMetrics.compositeIrScore})`,
    );

    console.log(
      '\n====================================================================================',
    );
    console.log(
      '📊 2. QUÉT TỶ LỆ HÒA TRỘN ALPHA SWEEP (0% AI -> 100% AI, CHẾ ĐỘ ADAPTIVE)',
    );
    console.log(
      '====================================================================================',
    );
    const tuning = await benchmarkService.runIrParameterTuningExperiment('B', {
      alphas: [0.0, 0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 1.0],
      thresholds: [0.55, 0.6, 0.65, 0.7, 0.75],
      minScores: [0.2, 0.25, 0.3],
      normalizeScore: true,
    });

    console.table(
      tuning.sweeps.ratioSweep.map((r: any) => ({
        'Tỷ lệ': r.ratioLabel,
        'Hit@1': r.hitAt1,
        'Hit@5': r.hitAt5,
        'MRR@5': r.mrrAt5,
        'NDCG@5': r.ndcgAt5,
        'Recall@5': r.recallAt5,
        TNR: r.tnr,
        Composite: r.compositeIrScore,
        'Avg(ms)': r.avgLatencyMs,
      })),
    );

    console.log(
      '\n====================================================================================',
    );
    console.log(
      '📊 3. QUÉT NGƯỠNG ĐIỂM SÀN MINSCORE (BƯỚC NHẢY CHUẨN 0.05: 0.15 -> 0.40, HYBRID 70-30 ADAPTIVE)',
    );
    console.log(
      '====================================================================================',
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
        },
        true,
      );
      minScoreRows.push({
        minScore: ms,
        Pass: `${s.metrics.totalPassed}/${s.totalQueries}`,
        'Hit@1': s.irMetrics.hitAt1,
        'Hit@5': s.irMetrics.hitAt5,
        'MRR@5': s.irMetrics.mrrAt5,
        'NDCG@5': s.irMetrics.ndcgAt5,
        'Recall@5': s.irMetrics.recallAt5,
        TNR: s.irMetrics.tnr,
        Composite: s.irMetrics.compositeIrScore,
        'Avg(ms)': s.irMetrics.avgLatencyMs,
      });
    }
    console.table(minScoreRows);
  } finally {
    await app.close();
    process.exit(0);
  }
}

runRealBenchmark().catch((err) => {
  console.error('❌ Lỗi khi chạy Real DB Benchmark:', err?.message || err);
  process.exit(1);
});
