google.charts.load('current');
google.charts.setOnLoadCallback(init);

function init() {
    // var url = 'https://docs.google.com/spreadsheets/d/1YpiTo7Fc3QvBdbuReCIcwtg7lnmZupQAH57phrDLotI/edit#gid=0';
    var url = "https://docs.google.com/spreadsheets/d/1YUydemYubpst02XTV4mt78FZFOIYTld1T2nTsUmYpNw/edit?resourcekey=&gid=1681666606#gid=1681666606";
    var query = new google.visualization.Query(url);
    // B: How many releases?, C: Day of the Week, D: Date, E: Time
    query.setQuery('select B, C, D, E');
    query.send(processSheetsData);
}

function processSheetsData(response) {
    if (response.isError()) {
        console.error('Error in query: ' + response.getMessage());
        return;
    }

    var data = response.getDataTable();
    var rows = data.getNumberOfRows();
    var cols = data.getNumberOfColumns();

    var array = [];
    for (var r = 0; r < rows; r++) {
        var releases = +data.getFormattedValue(r, 0);
        var day = data.getFormattedValue(r, 1);
        var date = data.getFormattedValue(r, 2);
        var time = data.getFormattedValue(r, 3);

        if (!day || !time || isNaN(releases)) continue;

        array.push({
            releases: releases,
            day: day.trim(),
            date: date.trim(),
            time: time.trim()
        });
    }

    renderData(array);
}

function renderData(rawData) {
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const rowLabels = days.map((d, i) => `${d.slice(0, 3)} → ${days[(i + 1) % 7].slice(0, 3)}`);

    const SHIFT_HOUR = 12;   // Logical day starts at 12:00 PM (Noon)
    const BANDWIDTH = 45;    // Smoothing spread in minutes
    const STEP_MINUTES = 10; // Gradient resolution

    // Automatically expand today's night row (e.g., Mon → Tue)
    // Account for the 12:00 PM shift: before noon belongs to the previous night's row
    const now = new Date();
    const jsDay = now.getDay(); // 0=Sun, 1=Mon...
    let todayRowIdx = (jsDay + 6) % 7; // Convert to 0=Mon ... 6=Sun
    if (now.getHours() < SHIFT_HOUR) {
        todayRowIdx = (todayRowIdx + 6) % 7; // Roll back 1 night if it's AM
    }

    // Convert current time to shifted minutes (0..1439)
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const nowShiftedMins = nowMins < SHIFT_HOUR * 60
        ? nowMins + (24 - SHIFT_HOUR) * 60
        : nowMins - SHIFT_HOUR * 60;

    function parseTimeToMinutes(timeStr) {
        const parts = timeStr.trim().split(" ");
        if (parts.length < 2) return null;
        let [h, m] = parts[0].split(":").map(Number);
        const period = parts[1].toUpperCase();
        if (period === "PM" && h !== 12) h += 12;
        if (period === "AM" && h === 12) h = 0;
        return h * 60 + m;
    }

    function formatShiftedMinutes(shiftedMin) {
        const actual = (shiftedMin + SHIFT_HOUR * 60) % 1440;
        let h = Math.floor(actual / 60);
        const m = actual % 60;
        const period = h >= 12 ? "PM" : "AM";
        h = h % 12 || 12;
        return `${h}:${String(m).padStart(2, "0")} ${period}`;
    }

    // 1. Parse rows onto the shifted overnight timeline
    const parsed = rawData
        .map(d => {
            const mins = parseTimeToMinutes(d.time);
            const dayIdx = days.indexOf(d.day);
            if (mins === null || dayIdx === -1) return null;

            let shiftedMins, rowIdx;
            if (mins < SHIFT_HOUR * 60) {
                shiftedMins = mins + (24 - SHIFT_HOUR) * 60;
                rowIdx = (dayIdx + 6) % 7;
            } else {
                shiftedMins = mins - SHIFT_HOUR * 60;
                rowIdx = dayIdx;
            }

            return { ...d, shiftedMins, rowIdx, rowLabel: rowLabels[rowIdx] };
        })
        .filter(Boolean);

    // 2. Group raw points by row
    const pointsByRow = new Map();
    rowLabels.forEach(label => pointsByRow.set(label, []));
    parsed.forEach(d => pointsByRow.get(d.rowLabel).push(d));

    // 3. Weighted Gaussian KDE
    const sampleTimes = d3.range(0, 1441, STEP_MINUTES);
    const gaussian = (x, mu, sigma) => Math.exp(-0.5 * Math.pow((x - mu) / sigma, 2));

    let globalMaxDensity = 0;
    const densityByRow = new Map();

    rowLabels.forEach(label => {
        const pts = pointsByRow.get(label);
        const curve = sampleTimes.map(t => {
            let density = 0;
            for (const p of pts) {
                density += p.releases * gaussian(t, p.shiftedMins, BANDWIDTH);
            }
            return { t, density };
        });

        const rowMax = d3.max(curve, d => d.density) || 0;
        if (rowMax > globalMaxDensity) globalMaxDensity = rowMax;
        densityByRow.set(label, curve);
    });

    const color = d3.scaleSequential(d3.interpolateInferno)
        .domain([0, globalMaxDensity || 1]);

    // 4. Build responsive collapsible day cards
    const container = d3.select('#app');
    container.selectAll('*').remove();

    const tooltip = d3.select('#tooltip');
    const viewWidth = 600;
    const barHeight = 52;
    const svgHeight = 76;
    const x = d3.scaleLinear().domain([0, 1440]).range([0, viewWidth]);

    rowLabels.forEach((label, i) => {
        const pts = pointsByRow.get(label);
        const curve = densityByRow.get(label);
        const totalReleases = d3.sum(pts, d => d.releases);
        const minT = pts.length ? d3.min(pts, d => d.shiftedMins) : null;
        const maxT = pts.length ? d3.max(pts, d => d.shiftedMins) : null;

        const card = container.append('details')
            .attr('class', 'day-card')
            .property('open', i === todayRowIdx);

        // Header / summary row (always visible)
        const summary = card.append('summary').attr('class', 'day-summary');

        // Left side: day label + release count
        const left = summary.append('span').attr('class', 'day-label-group');
        left.append('span').attr('class', 'day-label').text(label);

        if (pts.length > 0) {
            left.append('span').attr('class', 'day-count').text(`\u00A0 |\u00A0 ${totalReleases} releases logged`);
        } else {
            left.append('span').attr('class', 'day-count').text('· No data yet');
        }

        // Right side: current time on active day only
        if (i === todayRowIdx) {
            summary.append('span')
                .attr('class', 'day-meta')
                .text(`Now: ${formatShiftedMinutes(nowShiftedMins)}`);
        }

        const meta = summary.append('span').attr('class', 'day-meta');
        if (i === todayRowIdx) {
            meta.text(`${formatShiftedMinutes(nowShiftedMins)}`);
        }

        // Collapsible chart body
        const body = card.append('div').attr('class', 'day-body');
        const padX = 16;
        const svg = body.append('svg')
            .attr('viewBox', `${-padX} 0 ${viewWidth + padX * 2} ${svgHeight}`)
            .attr('preserveAspectRatio', 'xMidYMid meet')
            .style('width', '100%')
            .style('height', 'auto');

        // Smooth linearGradient
        const defs = svg.append('defs');
        const gradId = `row-grad-${i}`;
        const grad = defs.append('linearGradient')
            .attr('id', gradId)
            .attr('x1', '0%').attr('x2', '100%')
            .attr('y1', '0%').attr('y2', '0%');

        curve.forEach(pt => {
            grad.append('stop')
                .attr('offset', `${(pt.t / 1440) * 100}%`)
                .attr('stop-color', color(pt.density))
        });

        // Gradient bar
        svg.append('rect')
            .attr('x', 0).attr('y', 0)
            .attr('width', viewWidth)
            .attr('height', barHeight)
            .attr('rx', 2)
            .attr('fill', `url(#${gradId})`);

        // Midnight guide line
        svg.append('line')
            .attr('class', 'midnight-line')
            .attr('x1', x(720)).attr('x2', x(720))
            .attr('y1', 0).attr('y2', barHeight);

        // Current time indicator (only on today's active night card)
        if (i === todayRowIdx) {
            svg.append('circle')
                .attr('class', 'now-dot')
                .attr('cx', x(nowShiftedMins))
                .attr('cy', barHeight / 2)
                .attr('r', 5);
        }

        // Actual release tick marks
        svg.selectAll('.actual-tick')
            .data(pts)
            .enter()
            .append('line')
            .attr('x1', d => x(d.shiftedMins))
            .attr('x2', d => x(d.shiftedMins))
            .attr('y1', barHeight - 7)
            .attr('y2', barHeight)
            .attr('stroke', '#ffffff')
            .attr('stroke-opacity', 0.7)
            .attr('stroke-width', 1.5);


        // Clean compact x-axis (every 4 hours so labels never overlap on mobile)
        const xAxis = d3.axisBottom(x)
            .tickValues([0, 240, 480, 720, 960, 1200, 1440])
            .tickFormat(d => {
                if (d === 0 || d === 1440) return '12P';
                if (d === 720) return '12A';
                return formatShiftedMinutes(d).replace(':00 ', '').replace('PM', 'P').replace('AM', 'A');
            });

        svg.append('g')
            .attr('class', 'axis')
            .attr('transform', `translate(0, ${barHeight})`)
            .call(xAxis);

        // Hover / touch scrubbing indicator
        const hoverLine = svg.append('line')
            .attr('y1', 0).attr('y2', barHeight)
            .attr('stroke', '#ffffff')
            .attr('stroke-dasharray', '2 2')
            .style('opacity', 0)
            .style('pointer-events', 'none');

        function handlePointer(clientX, pageX, pageY) {
            const rect = svg.node().getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
            const hoveredMin = Math.round(ratio * 1440);
            const sx = x(hoveredMin);

            hoverLine.attr('x1', sx).attr('x2', sx).style('opacity', 1);

            const nearby = pts.filter(p => Math.abs(p.shiftedMins - hoveredMin) <= 30);
            const nearbyTotal = d3.sum(nearby, d => d.releases);

            tooltip
                .style('opacity', 1)
                .style('left', Math.min(pageX + 12, window.innerWidth - 190) + 'px')
                .style('top', (pageY - 58) + 'px')
                .html(`
                    <strong>${label}</strong> · ${formatShiftedMinutes(hoveredMin)}<br/>
                    <strong>${nearbyTotal}</strong> releases (${nearby.length} events)
                `);
        }

        svg.append('rect')
            .attr('width', viewWidth)
            .attr('height', barHeight)
            .attr('fill', 'transparent')
            .style('cursor', 'crosshair')
            .on('mousemove', function () {
                handlePointer(d3.event.clientX, d3.event.pageX, d3.event.pageY);
            })
            .on('touchstart touchmove', function () {
                const t = d3.event.touches[0];
                if (t) handlePointer(t.clientX, t.pageX, t.pageY);
            })
            .on('mouseleave touchend', () => {
                hoverLine.style('opacity', 0);
                tooltip.style('opacity', 0);
            });
    });
}