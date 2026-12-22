import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  JobPeakTracker,
  computeCpuFromDelta,
  formatBytesExact,
  formatCpuCores,
  formatPercentWithDenominator,
  parseCgroupMemoryValue,
  parseCgroupV1CpuAcctUsageUsec,
  parseCgroupV1CpuQuota,
  parseCgroupV1CpuStat,
  parseCgroupV2CpuMax,
  parseCgroupV2CpuStat,
  parseProcStatPpid,
  parseProcStatusRssBytes,
  walkProcessTreeMemory,
  type ProcReader,
} from './server-metrics';

describe('server-metrics', () => {
  it('1 & 2. computes CPU cores, % of quota, and % of host from delta usage and elapsed time', () => {
    // 0.42 cores over 2000ms => 840_000 usec delta
    const res = computeCpuFromDelta(1_000_000, 1_840_000, 2000, 0.93, 5);
    assert.ok(res);
    assert.equal(res.usedCores, 0.42);
    assert.equal(res.percentOfQuota, 45.2);
    assert.equal(res.percentOfHost, 8.4);
  });

  it('3. returns null percentOfQuota when quota is unavailable (never 0 or guess)', () => {
    const res = computeCpuFromDelta(0, 500_000, 1000, null, 5);
    assert.ok(res);
    assert.equal(res.usedCores, 0.5);
    assert.equal(res.percentOfQuota, null);
    assert.equal(res.percentOfHost, 10);
  });

  it('4. rejects counter reset, zero interval, and negative deltas safely', () => {
    assert.equal(computeCpuFromDelta(2_000_000, 1_000_000, 2000, 1, 4), null); // reset
    assert.equal(computeCpuFromDelta(1_000_000, 1_500_000, 0, 1, 4), null); // zero elapsed
    assert.equal(computeCpuFromDelta(1_000_000, 1_500_000, 50, 1, 4), null); // too short
    assert.equal(computeCpuFromDelta(-10, 1_000_000, 1000, 1, 4), null); // negative
  });

  it('5. parses cgroup v2 and cgroup v1 fixtures accurately', () => {
    assert.equal(parseCgroupV2CpuMax('93000 100000\n', 5), 0.93);
    assert.equal(parseCgroupV2CpuMax('max 100000\n', 5), null);
    assert.equal(parseCgroupV2CpuMax('', 5), null);

    const v2Stat = parseCgroupV2CpuStat(
      'usage_usec 12345678\nuser_usec 9000000\nnr_throttled 4\nthrottled_usec 250000\n'
    );
    assert.deepEqual(v2Stat, {
      usageUsec: 12345678,
      nrThrottled: 4,
      throttledUsec: 250000,
    });

    assert.equal(parseCgroupV1CpuQuota('100000\n', '100000\n', 4), 1);
    assert.equal(parseCgroupV1CpuQuota('-1\n', '100000\n', 4), null);
    assert.equal(parseCgroupV1CpuAcctUsageUsec('5000000000\n'), 5_000_000);
    assert.deepEqual(parseCgroupV1CpuStat('nr_throttled 2\nthrottled_time 5000000\n'), {
      nrThrottled: 2,
      throttledUsec: 5000,
    });

    assert.equal(parseCgroupMemoryValue('max\n', { treatUnlimitedAsNull: true }), null);
    assert.equal(
      parseCgroupMemoryValue('9223372036854771712\n', {
        treatUnlimitedAsNull: true,
        hostTotalBytes: 4 * 1024 ** 3,
      }),
      null
    );
    assert.equal(
      parseCgroupMemoryValue('3221225472\n', {
        treatUnlimitedAsNull: true,
        hostTotalBytes: 16 * 1024 ** 3,
      }),
      3221225472
    );
  });

  it('6. sums process tree including child processes and ignores vanished PIDs', () => {
    const reader: ProcReader = {
      listPids: () => [100, 200, 201, 999],
      readChildren: (pid) => {
        if (pid === 100) return [200, 201]; // 201 vanishes before status read
        if (pid === 200) return [202]; // nested ffmpeg child
        return [];
      },
      readStat: (pid) => {
        if (pid === 200) return '200 (python (3)) S 100 100 1';
        return null;
      },
      readStatus: (pid) => {
        if (pid === 100) return 'Name:\tnode\nVmRSS:\t125000 kB\n';
        if (pid === 200) return 'Name:\tpython3\nVmRSS:\t50000 kB\n';
        if (pid === 202) return 'Name:\tffmpeg\nVmRSS:\t500000 kB\n';
        return null; // 201 vanished mid-read
      },
      readSmapsRollup: () => null,
    };

    assert.equal(parseProcStatPpid('200 (python (3)) S 100 100 1'), 100);
    assert.equal(parseProcStatusRssBytes('VmRSS:\t125000 kB\n'), 125000 * 1024);

    const tree = walkProcessTreeMemory([100], reader);
    assert.equal(tree.method, 'rss');
    assert.equal(tree.processCount, 3);
    assert.equal(tree.skippedCount, 1);
    assert.equal(tree.totalBytes, (125000 + 50000 + 500000) * 1024);
  });

  it('6b. returns unavailable when process tree cannot be read (never fakes 0)', () => {
    const brokenReader: ProcReader = {
      listPids: () => [],
      readChildren: () => null,
      readStat: () => null,
      readStatus: () => null,
      readSmapsRollup: () => null,
    };
    const tree = walkProcessTreeMemory([100], brokenReader);
    assert.equal(tree.method, 'unavailable');
    assert.equal(tree.totalBytes, null);
  });

  it('7. isolates and resets JobPeakTracker peaks cleanly per job', () => {
    const tracker = new JobPeakTracker();
    tracker.recordSample({
      jobId: 'mc_job_aaa111',
      stage: 'pass1_reencode',
      cpuCores: 0.88,
      percentOfQuota: 94.6,
      cgroupMemoryBytes: 800 * 1024 * 1024,
      processTreeBytes: 650 * 1024 * 1024,
      tempBytes: 50 * 1024 * 1024,
      throttleEvents: 10,
      throttleMs: 400,
    });
    tracker.recordSample({
      jobId: 'mc_job_aaa111',
      stage: 'pass2_remux',
      cpuCores: 0.35,
      percentOfQuota: 37.6,
      cgroupMemoryBytes: 400 * 1024 * 1024,
      processTreeBytes: 250 * 1024 * 1024,
      tempBytes: 75 * 1024 * 1024,
      throttleEvents: 13,
      throttleMs: 550,
    });

    const jobA = tracker.get('mc_job_aaa111');
    assert.ok(jobA);
    assert.equal(jobA.peakCpuCores, 0.88);
    assert.equal(jobA.peakStage, 'pass1_reencode');
    assert.equal(jobA.peakTempBytes, 75 * 1024 * 1024);
    assert.equal(jobA.throttleDeltaEvents, 3);
    assert.equal(jobA.throttleDeltaMs, 150);

    // New job must NOT inherit peaks from jobA
    const jobB = tracker.recordSample({
      jobId: 'mc_job_bbb222',
      stage: 'probing',
      cpuCores: 0.12,
      percentOfQuota: 12.9,
      cgroupMemoryBytes: 200 * 1024 * 1024,
      processTreeBytes: 140 * 1024 * 1024,
      tempBytes: 12 * 1024 * 1024,
      throttleEvents: 13,
      throttleMs: 550,
    });
    assert.equal(jobB.peakCpuCores, 0.12);
    assert.equal(jobB.peakCgroupMemoryBytes, 200 * 1024 * 1024);
    assert.equal(jobB.peakTempBytes, 12 * 1024 * 1024);
    assert.equal(jobB.throttleDeltaEvents, 0);
  });

  it('8 & 9 & 10. formats small temp in MB, marks unavailable honestly, and includes CPU denominators', () => {
    assert.equal(formatBytesExact(12 * 1024 * 1024), '12.0 MB');
    assert.equal(formatBytesExact(17 * 1024 * 1024), '17.0 MB');
    assert.equal(formatBytesExact(3 * 1024 * 1024 * 1024), '3.00 GB');
    assert.equal(formatBytesExact(null), 'Tidak tersedia');

    assert.equal(formatCpuCores(0.42), '0.42 core');
    assert.equal(formatCpuCores(null), 'Tidak tersedia');
    assert.equal(formatPercentWithDenominator(45.2, 'kuota'), '45.2% kuota');
    assert.equal(formatPercentWithDenominator(8.4, 'host'), '8.4% host');
    assert.equal(formatPercentWithDenominator(null, 'kuota'), 'Tidak tersedia');
  });
});
