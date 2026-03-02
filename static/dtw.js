document.addEventListener('DOMContentLoaded', () => {
    // Initialize Bootstrap Popovers
    const popoverTriggerList = document.querySelectorAll('[data-bs-toggle="popover"]');
    [...popoverTriggerList].map(popoverTriggerEl => new bootstrap.Popover(popoverTriggerEl));

    // --- DOM Elements ---
    const uploadForms = document.querySelectorAll('.upload-form');
    const compareBtn = document.getElementById('compareBtn');
    const resultText = document.getElementById('resultText');
    const similarityText = document.getElementById('similarityText');
    const playersSection = document.getElementById('playersSection');
    const videoPlayer1 = document.getElementById('videoPlayer1');
    const videoPlayer2 = document.getElementById('videoPlayer2');
    let dtwAngleCharts = {};

    // --- Task Polling ---
    function pollTaskStatus(taskId, onComplete, onError, onProgress) {
        const interval = setInterval(async () => {
            try {
                const response = await fetch(`/flask/api/task_status/${taskId}`);
                if (!response.ok) {
                    // Stop on non-200 responses, but try to parse error
                    const errorData = await response.json().catch(() => ({ message: 'Polling failed with server error' }));
                    throw new Error(errorData.message || 'Polling failed');
                }
                const task = await response.json();

                if (task.status === 'completed') {
                    clearInterval(interval);
                    if (onComplete) onComplete(task.result);
                } else if (task.status === 'failed') {
                    clearInterval(interval);
                    if (onError) onError(new Error(task.message || 'Task failed'));
                } else if (task.status === 'processing') {
                    if (onProgress) onProgress(task);
                }
            } catch (error) {
                clearInterval(interval);
                if (onError) onError(error);
            }
        }, 2000); // Poll every 2 seconds
    }


    function drawDtwAngleCharts(angleData1, angleData2) {
        // Destroy existing charts
        Object.values(dtwAngleCharts).forEach(chart => chart.destroy());
        dtwAngleCharts = {};

        const labels1 = angleData1.map(d => d.frame_id);
        const labels2 = angleData2.map(d => d.frame_id);
        const labels = labels1.length > labels2.length ? labels1 : labels2;

        const anglesToChart = [
            { id: 'dtwLeftElbowChart', key: 'left_elbow', label: '左肘' },
            { id: 'dtwRightElbowChart', key: 'right_elbow', label: '右肘' },
            { id: 'dtwLeftShoulderChart', key: 'left_shoulder', label: '左肩' },
            { id: 'dtwRightShoulderChart', key: 'right_shoulder', label: '右肩' },
            { id: 'dtwLeftHipChart', key: 'left_hip', label: '左腰' },
            { id: 'dtwRightHipChart', key: 'right_hip', label: '右腰' },
            { id: 'dtwLeftKneeChart', key: 'left_knee', label: '左膝' },
            { id: 'dtwRightKneeChart', key: 'right_knee', label: '右膝' },
        ];

        anglesToChart.forEach(angleInfo => {
            const canvas = document.getElementById(angleInfo.id);
            const data1 = angleData1.map(d => d[angleInfo.key]);
            const data2 = angleData2.map(d => d[angleInfo.key]);

            dtwAngleCharts[angleInfo.id] = new Chart(canvas, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [
                        {
                            label: 'ビデオ1',
                            data: data1,
                            borderColor: '#0d6efd',
                            fill: false,
                        },
                        {
                            label: 'ビデオ2',
                            data: data2,
                            borderColor: '#adff2f',
                            fill: false,
                        }
                    ]
                },
                options: {
                    responsive: true,
                    plugins: {
                        title: {
                            display: true,
                            text: angleInfo.label
                        }
                    },
                    scales: {
                        x: {
                            display: true,
                            title: {
                                display: true,
                                text: 'Frame'
                            }
                        },
                        y: {
                            display: true,
                            title: {
                                display: true,
                                text: '角度'
                            }
                        }
                    }
                }
            });
        });
    }

    // --- State ---
    const state = {
        video1: { id: null, landmarks: null, player: null, trimStart: 0, trimEnd: 0, flipX: false },
        video2: { id: null, landmarks: null, player: null, trimStart: 0, trimEnd: 0, flipX: false },
        syncedPlayer: { player: null },
    };
    const TARGET_FPS = 30;

    const POSE_CONNECTIONS = [
        [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
        [11, 12], [11, 23], [12, 24], [23, 24],
        [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
        [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
        [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],
        [24, 26], [26, 28], [28, 30], [28, 32], [30, 32]
    ];

    // --- Upload & Compare Logic ---
    uploadForms.forEach(form => {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const videoNum = e.target.dataset.videoId;
            const statusEl = document.getElementById(`status${videoNum}`);
            const fileInput = e.target.querySelector('.video-file');
            if (!fileInput.files[0]) { statusEl.textContent = 'ファイルを選択してください。'; return; }
            
            statusEl.innerHTML = `
                <div class="progress" style="height: 20px;">
                    <div class="progress-bar progress-bar-striped progress-bar-animated" role="progressbar" style="width: 100%">アップロード中...</div>
                </div>`;

            const videoUrl = URL.createObjectURL(fileInput.files[0]);
            const videoPlayer = videoNum === '1' ? videoPlayer1 : videoPlayer2;
            videoPlayer.src = videoUrl;
            videoPlayer.muted = true; // Mute the video
            videoPlayer.style.display = 'block';

            try {
                const formData = new FormData();
                formData.append('video', fileInput.files[0]);
                const response = await fetch('/flask/api/upload_for_dtw', { method: 'POST', body: formData });
                
                if (response.status !== 202) { // Expect 202 Accepted
                    const errorData = await response.json().catch(() => ({ error: 'Upload failed' }));
                    throw new Error(errorData.error || 'Upload failed');
                }
                
                const { task_id } = await response.json();
                statusEl.innerHTML = `
                    <div class="progress" style="height: 20px;">
                        <div class="progress-bar progress-bar-striped progress-bar-animated" role="progressbar" style="width: 100%">サーバーで解析中...</div>
                    </div>`;

                pollTaskStatus(task_id,
                    // onComplete
                    async (result) => {
                        state[`video${videoNum}`].id = result.processing_id;
                        statusEl.textContent = `データ取得中... (ID: ${result.processing_id.substring(0, 8)}...)`;

                        // Fetch landmark data
                        const landmarksRes = await fetch(`/flask/api/get_pose_data/${result.processing_id}`);
                        if (!landmarksRes.ok) throw new Error('Failed to get video data');
                        const landmarksData = await landmarksRes.json();
                        state[`video${videoNum}`].landmarks = landmarksData.frames;
                        state[`video${videoNum}`].trimEnd = landmarksData.frames.length -1;

                        statusEl.textContent = `処理完了 (ID: ${result.processing_id.substring(0, 8)}...)`;

                        if (state.video1.landmarks && state.video2.landmarks) {
                            playersSection.classList.remove('d-none');
                            initializePlayers();
                            compareBtn.disabled = false;
                        }
                    },
                    // onError
                    (error) => { statusEl.textContent = `エラー: ${error.message}`; }
                );

            } catch (error) { statusEl.textContent = `エラー: ${error.message}`; }
        });
    });

    compareBtn.addEventListener('click', async () => {
        resultText.textContent = '比較タスクを開始中...';
        similarityText.textContent = '- %';
        
        try {
            const response = await fetch('/flask/api/compare_dtw', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    video1_id: state.video1.id,
                    video2_id: state.video2.id,
                    trim1_start: state.video1.trimStart,
                    trim1_end: state.video1.trimEnd,
                    trim2_start: state.video2.trimStart,
                    trim2_end: state.video2.trimEnd,
                })
            });

            if (response.status !== 202) {
                const errorData = await response.json().catch(() => ({ error: 'Comparison failed' }));
                throw new Error(errorData.error || 'Comparison failed');
            }

            const { task_id } = await response.json();
            resultText.textContent = '比較処理をバックグラウンドで実行中...';

            pollTaskStatus(task_id,
                // onComplete
                async (compareData) => {
                    const [data1Res, data2Res] = await Promise.all([
                        fetch(`/flask/api/get_pose_data_with_angles/${state.video1.id}`),
                        fetch(`/flask/api/get_pose_data_with_angles/${state.video2.id}`)
                    ]);

                    if (!data1Res.ok) throw new Error('Failed to get video 1 data');
                    if (!data2Res.ok) throw new Error('Failed to get video 2 data');
                    
                    const data1 = await data1Res.json();
                    const data2 = await data2Res.json();

                    state.video1.landmarks = data1.frames;
                    state.video2.landmarks = data2.frames;

                    similarityText.textContent = `類似度: ${compareData.similarity_percentage.toFixed(2)} %`;
                    resultText.textContent = `(DTW距離: ${compareData.dtw_distance.toFixed(4)})`;

                    initializePlayers(true);

                    const trimmedAngles1 = data1.angles.slice(state.video1.trimStart, state.video1.trimEnd + 1);
                    const trimmedAngles2 = data2.angles.slice(state.video2.trimStart, state.video2.trimEnd + 1);
                    drawDtwAngleCharts(trimmedAngles1, trimmedAngles2);
                },
                // onError
                (error) => { resultText.textContent = `エラー: ${error.message}`; }
            );

        } catch (error) { resultText.textContent = `エラー: ${error.message}`; }
    });

    // --- Player Initialization ---
    function initializePlayers(isComparing = false) {
        if (!isComparing) {
            state.video1.player = createPlayer('1', { data: state.video1.landmarks, isSynced: false });
            state.video2.player = createPlayer('2', { data: state.video2.landmarks, isSynced: false });
        }
        if (isComparing) {
            state.syncedPlayer.player = createPlayer('3', { isSynced: true });
        }
    }

    // --- Player Factory ---
    function createPlayer(id, { data, isSynced }) {
        const canvas = document.getElementById(`canvas${id}`);
        const videoPlayer = document.getElementById(`videoPlayer${id}`);
        const controlsContainer = document.getElementById(`controls${id}`);
        const ctx = canvas.getContext('2d');
        let animationFrameId = null, isPlaying = false, lastTimestamp = 0;
        let p = { rate: 1.0, frame: 0, frame1: 0, frame2: 0, flipX: false }; // player state
        let s;
        // --- Control Creation ---
        if (isSynced) {
            controlsContainer.innerHTML = `
                <div class="row align-items-center gx-2">
                    <div class="col-auto">
                        <button class="btn btn-primary play-btn">同時再生</button>
                        <button class="btn btn-secondary pause-btn">停止</button>
                        <button class="btn btn-info flip-x-btn-1">ビデオ1反転</button>
                        <button class="btn btn-info flip-x-btn-2">ビデオ2反転</button>
                    </div>
                     <div class="col-auto">
                        <select class="form-select speed-control" style="width: auto;">
                            <option value="0.25">0.25x</option><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="1.5">1.5x</option><option value="2">2x</option>
                        </select>
                    </div>
                    <div class="col">
                        <label class="form-label small mb-0">ビデオ1: <span class="frame-status1">${state.video1.trimStart}/${state.video1.trimEnd}</span></label>
                        <input type="range" class="form-range slider1" min="${state.video1.trimStart}" max="${state.video1.trimEnd}" value="${state.video1.trimStart}">
                    </div>
                    <div class="col">
                        <label class="form-label small mb-0">ビデオ2: <span class="frame-status2">${state.video2.trimStart}/${state.video2.trimEnd}</span></label>
                        <input type="range" class="form-range slider2" min="${state.video2.trimStart}" max="${state.video2.trimEnd}" value="${state.video2.trimStart}">
                    </div>
                </div>
            `;
        } else {
            controlsContainer.innerHTML = `
                <div class="d-flex align-items-center">
                    <button class="btn btn-primary play-btn">再生</button>
                    <button class="btn btn-secondary pause-btn">停止</button>
                    <button class="btn btn-info flip-x-btn">反転</button>
                    <select class="form-select mx-2 speed-control" style="width: auto;">
                        <option value="0.25">0.25x</option><option value="0.5">0.5x</option><option value="1" selected>1x</option><option value="1.5">1.5x</option><option value="2">2x</option>
                    </select>
                    <input type="range" class="form-range slider" min="0" max="${data.length - 1}" value="0">
                    <span class="text-nowrap ms-2 frame-status">0/${data.length - 1}</span>
                </div>
            `;
        }

        const videoState = state[`video${id}`];

        // --- Drawing ---
        function draw(frameIdx1, frameIdx2) {
            const cw = canvas.clientWidth, ch = canvas.clientHeight;
            if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
            ctx.clearRect(0, 0, cw, ch);
            if (isSynced) {
                drawPose(ctx, state.video1.landmarks[frameIdx1], '#0d6efd', state.video1.flipX);
                drawPose(ctx, state.video2.landmarks[frameIdx2], '#adff2f', state.video2.flipX);
            } else {
                drawPose(ctx, data[frameIdx1], '#0d6efd', p.flipX);
            }
        }

        // --- Animation Loop ---
        function animate(timestamp) {
            if (!isPlaying) return;
            const deltaTime = (timestamp - lastTimestamp) / 1000;
            lastTimestamp = timestamp;
            const framesToAdvance = deltaTime * TARGET_FPS * p.rate;

                if (isSynced) {
                    const v1Done = p.frame1 >= state.video1.trimEnd;
                    const v2Done = p.frame2 >= state.video2.trimEnd;
                    if (v1Done && v2Done) { pause(); return; }
                    if (!v1Done) p.frame1 += framesToAdvance;
                    if (!v2Done) p.frame2 += framesToAdvance;
                    const f1 = Math.min(Math.floor(p.frame1), state.video1.trimEnd);
                    const f2 = Math.min(Math.floor(p.frame2), state.video2.trimEnd);
                    draw(f1, f2);
                    const s1 = controlsContainer.querySelector('.slider1'), s2 = controlsContainer.querySelector('.slider2');
                    s1.value = f1; s2.value = f2;
                    controlsContainer.querySelector('.frame-status1').textContent = `${f1}/${s1.max}`;
                    controlsContainer.querySelector('.frame-status2').textContent = `${f2}/${s2.max}`;
                } else {
                    p.frame += framesToAdvance;
                    let frameToDraw = Math.floor(p.frame);
                    if (frameToDraw > videoState.trimEnd) {
                        frameToDraw = videoState.trimStart; // Loop
                        p.frame = videoState.trimStart;
                    }
                    if (frameToDraw !== p.currentFrame) {
                        draw(frameToDraw);
                        p.currentFrame = frameToDraw;
                        const s = controlsContainer.querySelector('.slider');
                        s.value = frameToDraw;
                        controlsContainer.querySelector('.frame-status').textContent = `${frameToDraw}/${s.max}`;
                        videoPlayer.currentTime = frameToDraw / TARGET_FPS;
                    }
                }
            animationFrameId = requestAnimationFrame(animate);
        }

        // --- Controls Logic ---
        function play() {
            if (isPlaying) return;
            if (isSynced) {
                if (p.frame1 >= state.video1.trimEnd && p.frame2 >= state.video2.trimEnd) {
                    p.frame1 = state.video1.trimStart;
                    p.frame2 = state.video2.trimStart;
                }
            } else {
                if (p.frame >= videoState.trimEnd) p.frame = videoState.trimStart;
                videoPlayer.play();
            }
            isPlaying = true; lastTimestamp = performance.now();
            animationFrameId = requestAnimationFrame(animate);
        }

        function pause() { 
            isPlaying = false; 
            if (!isSynced) videoPlayer.pause();
            cancelAnimationFrame(animationFrameId); 
        }

        controlsContainer.querySelector('.play-btn').addEventListener('click', play);
        controlsContainer.querySelector('.pause-btn').addEventListener('click', pause);

            if (isSynced) {
                const s1 = controlsContainer.querySelector('.slider1'), s2 = controlsContainer.querySelector('.slider2');
                s1.addEventListener('input', (e) => { pause(); p.frame1 = parseInt(e.target.value, 10); controlsContainer.querySelector('.frame-status1').textContent = `${Math.floor(p.frame1)}/${s1.max}`; draw(Math.floor(p.frame1), Math.floor(p.frame2)); });
                s2.addEventListener('input', (e) => { pause(); p.frame2 = parseInt(e.target.value, 10); controlsContainer.querySelector('.frame-status2').textContent = `${Math.floor(p.frame2)}/${s2.max}`; draw(Math.floor(p.frame1), Math.floor(p.frame2)); });
                controlsContainer.querySelector('.speed-control').addEventListener('change', (e) => { p.rate = parseFloat(e.target.value); });

                const flipXBtn1 = controlsContainer.querySelector('.flip-x-btn-1');
                if (flipXBtn1) {
                    flipXBtn1.addEventListener('click', () => {
                        state.video1.flipX = !state.video1.flipX;
                        draw(Math.floor(p.frame1), Math.floor(p.frame2)); // Redraw with new flipX state
                    });
                }

                const flipXBtn2 = controlsContainer.querySelector('.flip-x-btn-2');
                if (flipXBtn2) {
                    flipXBtn2.addEventListener('click', () => {
                        state.video2.flipX = !state.video2.flipX;
                        draw(Math.floor(p.frame1), Math.floor(p.frame2)); // Redraw with new flipX state
                    });
                }
            } else {
                s = controlsContainer.querySelector('.slider');
                s.addEventListener('input', (e) => {
                    pause();
                    p.frame = parseInt(e.target.value, 10);
                    p.currentFrame = p.frame;
                    controlsContainer.querySelector('.frame-status').textContent = `${p.currentFrame}/${s.max}`;
                    draw(p.currentFrame);
                    videoPlayer.currentTime = p.currentFrame / TARGET_FPS;
                });



                const flipXBtn = controlsContainer.querySelector('.flip-x-btn');
                if (flipXBtn) {
                    flipXBtn.addEventListener('click', () => {
                        p.flipX = !p.flipX;
                        videoState.flipX = p.flipX; // Update global state
                        draw(p.currentFrame, null); // Redraw with new flipX state
                    });
                }

                const setStartBtn = document.getElementById(`setStartBtn${id}`);
                const setEndBtn = document.getElementById(`setEndBtn${id}`);
                const resetTrimBtn = document.getElementById(`resetTrimBtn${id}`);
                const recommendTrimBtn = document.getElementById(`recommendTrimBtn${id}`);

                setStartBtn.addEventListener('click', () => { if (p.currentFrame < videoState.trimEnd) { videoState.trimStart = p.currentFrame; s.min = videoState.trimStart; } });
                setEndBtn.addEventListener('click', () => { if (p.currentFrame > videoState.trimStart) { videoState.trimEnd = p.currentFrame; s.max = videoState.trimEnd; } });
                resetTrimBtn.addEventListener('click', () => {
                    videoState.trimStart = 0;
                    videoState.trimEnd = data.length - 1;
                    s.min = 0;
                    s.max = data.length - 1;
                    p.frame = 0;
                    p.currentFrame = 0;
                    draw(0, null);
                });
                recommendTrimBtn.addEventListener('click', () => recommendTrim(id));
                controlsContainer.querySelector('.speed-control').addEventListener('change', (e) => { p.rate = parseFloat(e.target.value); });
            }        function setCurrentFrame(frame) {
            pause();
            p.frame = frame;
            p.currentFrame = frame;
            controlsContainer.querySelector('.frame-status').textContent = `${p.currentFrame}/${s.max}`;
            draw(p.currentFrame);
            videoPlayer.currentTime = p.currentFrame / TARGET_FPS;
        }

        return { setCurrentFrame };
    }

    async function recommendTrim(videoNum) {
        resultText.textContent = '最適なトリミング区間を検索中... この処理には数分かかる場合があります。';
        const recommendBtn1 = document.getElementById('recommendTrimBtn1');
        const recommendBtn2 = document.getElementById('recommendTrimBtn2');
        recommendBtn1.disabled = true;
        recommendBtn2.disabled = true;

        try {
            const response = await fetch('/flask/api/recommend_trim', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ video1_id: state.video1.id, video2_id: state.video2.id })
            });
            
            if (response.status !== 202) {
                const errorData = await response.json().catch(() => ({ error: 'Recommend trim failed' }));
                throw new Error(errorData.error || 'Recommend trim failed');
            }

            const { task_id } = await response.json();
            resultText.textContent = 'おすすめ区間の検索をバックグラウンドで実行中...';

            pollTaskStatus(task_id,
                // onComplete
                (data) => {
                    state.video1.trimStart = data.video1.start;
                    state.video1.trimEnd = data.video1.end;
                    state.video2.trimStart = data.video2.start;
                    state.video2.trimEnd = data.video2.end;

                    updatePlayerUI(1);
                    updatePlayerUI(2);

                    resultText.textContent = 'おすすめのトリミング区間を適用しました。';
                },
                // onError
                (error) => { resultText.textContent = `エラー: ${error.message}`; },
                // onFinally
                () => {
                    recommendBtn1.disabled = false;
                    recommendBtn2.disabled = false;
                }
            );
        } catch (error) {
            resultText.textContent = `エラー: ${error.message}`;
            recommendBtn1.disabled = false;
            recommendBtn2.disabled = false;
        }
    }

    function updatePlayerUI(videoNum) {
        const playerState = state[`video${videoNum}`];
        const controlsContainer = document.getElementById(`controls${videoNum}`);
        const slider = controlsContainer.querySelector('.slider');
        slider.min = playerState.trimStart;
        slider.max = playerState.trimEnd;
        slider.value = playerState.trimStart;
        if(playerState.player) {
            playerState.player.setCurrentFrame(playerState.trimStart);
        }
    }

    function drawPose(ctx, landmarks, color, flipX = false) {
        if (!landmarks || landmarks.length === 0) return;
        const leftHip = landmarks[23], rightHip = landmarks[24];
        let anchorX = 0.5, anchorY = 0.5;
        if (leftHip && rightHip) { anchorX = (leftHip.x + rightHip.x) / 2; anchorY = (leftHip.y + rightHip.y) / 2; }
        const scale = ctx.canvas.width * 0.8, cX = ctx.canvas.width / 2, cY = ctx.canvas.height / 2;
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;

        const transformX = (x) => flipX ? cX - (x - cX) : x;

        POSE_CONNECTIONS.forEach(conn => {
            const startLm = landmarks[conn[0]], endLm = landmarks[conn[1]];
            if (startLm && endLm) {
                const startX = transformX(cX + (startLm.x - anchorX) * scale), startY = cY + (startLm.y - anchorY) * scale;
                const endX = transformX(cX + (endLm.x - anchorX) * scale), endY = cY + (endLm.y - anchorY) * scale;
                ctx.beginPath(); ctx.moveTo(startX, startY); ctx.lineTo(endX, endY); ctx.stroke();
            }
        });
        landmarks.forEach(lm => {
            if (lm) {
                const lmX = transformX(cX + (lm.x - anchorX) * scale), lmY = cY + (lm.y - anchorY) * scale;
                ctx.beginPath(); ctx.arc(lmX, lmY, 4, 0, 2 * Math.PI); ctx.fill();
            }
        });
    }
});
