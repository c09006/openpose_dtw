document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements

    const canvas = document.getElementById('poseCanvas');
    const ctx = canvas.getContext('2d');
    const videoPlayer = document.getElementById('videoPlayer');

    const animationControls = document.getElementById('animationControls');
    const playBtn = document.getElementById('playBtn');
    const pauseBtn = document.getElementById('pauseBtn');
    const frameSlider = document.getElementById('frameSlider');
    const frameStatus = document.getElementById('frameStatus');
    const speedControl = document.getElementById('speedControl');
    const uploadForm = document.getElementById('uploadForm');
    const uploadProgress = document.getElementById('uploadProgress');
    const setStartBtn = document.getElementById('setStartBtn');
    const setEndBtn = document.getElementById('setEndBtn');
    const resetTrimBtn = document.getElementById('resetTrimBtn');

    // State
    let frames = [];
    let currentFrame = 0;
    let preciseCurrentFrame = 0;
    let isPlaying = false;
    let animationFrameId = null;
    let trimStart = 0;
    let trimEnd = 0;
    let playbackRate = 1.0;
    let lastTimestamp = 0;
    const TARGET_FPS = 30;
    let angleCharts = {};

    function drawAngleCharts(angleData) {
        // Destroy existing charts
        Object.values(angleCharts).forEach(chart => chart.destroy());
        angleCharts = {};

        const labels = angleData.map(d => d.frame_id);

        const anglesToChart = [
            { id: 'leftElbowChart', key: 'left_elbow', label: '左肘' },
            { id: 'rightElbowChart', key: 'right_elbow', label: '右肘' },
            { id: 'leftShoulderChart', key: 'left_shoulder', label: '左肩' },
            { id: 'rightShoulderChart', key: 'right_shoulder', label: '右肩' },
            { id: 'leftHipChart', key: 'left_hip', label: '左腰' },
            { id: 'rightHipChart', key: 'right_hip', label: '右腰' },
            { id: 'leftKneeChart', key: 'left_knee', label: '左膝' },
            { id: 'rightKneeChart', key: 'right_knee', label: '右膝' },
        ];

        anglesToChart.forEach(angleInfo => {
            const canvas = document.getElementById(angleInfo.id);
            const data = angleData.map(d => d[angleInfo.key]);

            angleCharts[angleInfo.id] = new Chart(canvas, {
                type: 'line',
                data: {
                    labels: labels,
                    datasets: [{
                        label: angleInfo.label,
                        data: data,
                        borderColor: 'rgba(54, 162, 235, 1)',
                        fill: false,
                    }]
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


    const POSE_CONNECTIONS = [
        [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
        [11, 12], [11, 23], [12, 24], [23, 24],
        [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
        [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
        [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],
        [24, 26], [26, 28], [28, 30], [28, 32], [30, 32]
    ];

    function loadAndDisplayFrames(newFrames) {
        frames = newFrames;
        if (frames.length > 0) {
            resetTrim();
            drawFrame(0);
            animationControls.style.display = 'block';
        } else {
            animationControls.style.display = 'none';
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            alert('No frames detected or returned.');
        }
    }



    function updateFrameStatus() {
        frameStatus.textContent = `フレーム: ${currentFrame} / ${frames.length - 1}`;
    }

    function drawFrame(frameIndex) {
        if (frameIndex < 0 || frameIndex >= frames.length) return;
        currentFrame = frameIndex;
        frameSlider.value = frameIndex;
        updateFrameStatus();
        const landmarks = frames[frameIndex].landmarks;
        const canvasWidth = canvas.clientWidth, canvasHeight = canvas.clientHeight;
        if (canvas.width !== canvasWidth || canvas.height !== canvasHeight) { canvas.width = canvasWidth; canvas.height = canvasHeight; }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (!landmarks) return;
        ctx.strokeStyle = '#00FF00'; ctx.fillStyle = '#FF0000'; ctx.lineWidth = 2;
        POSE_CONNECTIONS.forEach(conn => {
            const start = landmarks[conn[0]], end = landmarks[conn[1]];
            if (start && end) { ctx.beginPath(); ctx.moveTo(start.x * canvasWidth, start.y * canvasHeight); ctx.lineTo(end.x * canvasWidth, end.y * canvasHeight); ctx.stroke(); }
        });
        landmarks.forEach(landmark => {
            if (landmark) { ctx.beginPath(); ctx.arc(landmark.x * canvasWidth, landmark.y * canvasHeight, 4, 0, 2 * Math.PI); ctx.fill(); }
        });
    }

    function animate(timestamp) {
        if (!isPlaying) return;
        const deltaTime = (timestamp - lastTimestamp) / 1000; // in seconds
        lastTimestamp = timestamp;
        const framesToAdvance = deltaTime * TARGET_FPS * playbackRate;
        preciseCurrentFrame += framesToAdvance;
        let frameToDraw = Math.floor(preciseCurrentFrame);
        if (frameToDraw > trimEnd) {
            frameToDraw = trimStart; // Loop
            preciseCurrentFrame = trimStart;
        }
        if (frameToDraw !== currentFrame) {
            drawFrame(frameToDraw);
            videoPlayer.currentTime = frameToDraw / TARGET_FPS;
        }
        animationFrameId = requestAnimationFrame(animate);
    }

    function play() {
        if (isPlaying) return;
        if (currentFrame < trimStart || currentFrame >= trimEnd) {
            currentFrame = trimStart;
        }
        preciseCurrentFrame = currentFrame;
        lastTimestamp = performance.now();
        isPlaying = true;
        videoPlayer.play();
        animationFrameId = requestAnimationFrame(animate);
    }

    function pause() { 
        isPlaying = false; 
        videoPlayer.pause();
        cancelAnimationFrame(animationFrameId); 
    }

    function resetTrim() {
        trimStart = 0;
        trimEnd = frames.length > 0 ? frames.length - 1 : 0;
        frameSlider.min = trimStart;
        frameSlider.max = trimEnd;
        frameSlider.value = trimStart;
        currentFrame = trimStart;
        preciseCurrentFrame = trimStart;
        updateFrameStatus();
    }

    playBtn.addEventListener('click', play);
    pauseBtn.addEventListener('click', pause);
    speedControl.addEventListener('change', (e) => { playbackRate = parseFloat(e.target.value); });
    frameSlider.addEventListener('input', (e) => { 
        pause(); 
        preciseCurrentFrame = parseInt(e.target.value, 10); 
        drawFrame(preciseCurrentFrame); 
        videoPlayer.currentTime = preciseCurrentFrame / TARGET_FPS;
    });
    setStartBtn.addEventListener('click', () => { if (currentFrame < trimEnd) { trimStart = currentFrame; frameSlider.min = trimStart; } });
    setEndBtn.addEventListener('click', () => { if (currentFrame > trimStart) { trimEnd = currentFrame; frameSlider.max = trimEnd; } });
    resetTrimBtn.addEventListener('click', () => { resetTrim(); drawFrame(currentFrame); });

    // Upload Logic
    uploadForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const videoFile = document.getElementById('videoFile').files[0];
        if (!videoFile) { alert('Please select a video file.'); return; }
        uploadProgress.style.display = 'block';
        animationControls.style.display = 'none';
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        videoPlayer.style.display = 'none';
        try {
            const formData = new FormData();
            formData.append('video', videoFile);

            const videoUrl = URL.createObjectURL(videoFile);
            videoPlayer.src = videoUrl;
            videoPlayer.style.display = 'block';

            const response = await fetch('/flask/api/upload', { method: 'POST', body: formData });
            if (!response.ok) { const errorData = await response.json(); throw new Error(errorData.error || `HTTPエラー! status: ${response.status}`); }
            const result = await response.json();
            loadAndDisplayFrames(result.frames);
            drawAngleCharts(result.angles);
        } catch (error) {
            console.error('ファイルアップロードエラー:', error);
            alert(`ファイルアップロードエラー: ${error.message}`);
        } finally {
            uploadProgress.style.display = 'none';
        }
    });
});
